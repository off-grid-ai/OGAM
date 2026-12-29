/**
 * ModelResidencyManager
 *
 * Keeps resident on-device models within a RAM budget. Callers ask to make a
 * model resident; the manager evicts others per the shared residency policy in
 * @offgrid/models (the same rules Off Grid Desktop runs), unloading via each
 * resident's registered unload fn, before loading the new one. This file only
 * does the IO: device memory reads, the model lock, and the unloads. Load/unload
 * are injected by the caller, so this stays decoupled from the text/image/
 * whisper/tts services and is unit-testable.
 *
 * See docs/design/MODEL_ROUTING.md §5.1–5.2.
 */
import { AppState, Platform } from 'react-native';
import { hardwareService } from '../hardware';
import { pictureFreeMemoryMB } from '../pictureFreeMemory';
import logger from '../../utils/logger';
import {
  planEviction,
  admissionBudgetMB,
  dirtyHeadroomMB,
  runsAloneFits,
  RUNS_ALONE_MARGIN_MB,
  hasDirtyPressure,
  exceedsDirtyCeiling,
  fitsWithoutEviction,
  memoryWarningVictims,
  freesIdleSpeechForGeneration,
  type Resident,
} from '@offgrid/models';
import { computeBudgetMB } from './budget';
import { LoadPolicy } from '../memoryBudget';
import {
  formatMakeRoomForLine,
  formatOverrideForcingLine,
  formatOverrideForcedLine,
} from './logging';
import {
  UnloadFn,
  MIN_BUDGET_MB,
  RegisteredResident,
  ResidentSpec,
  EnsureResult,
  stripUnload,
} from './residents';

/** How long a model that runs alone waits for the memory of the models unloaded for it, and how often it looks. */
const FREED_MEMORY_WAIT_MS = 5000;
const FREED_MEMORY_POLL_MS = 250;
/** How far short a model that unloads the others may be before the unload is not worth trying. */
const NEAR_MISS_MB = 1024;

class ModelResidencyManager {
  private readonly residents = new Map<string, RegisteredResident>();
  private readonly residentRegistrations = new Map<string, symbol>();
  private budgetOverrideMB: number | null = null;
  /** When a model last let go of its memory: the system may still be handing it back. */
  private lastFreedAt = 0;
  /**
   * Current load policy (single owner). The View (settings screen) dispatches an
   * intent via setLoadPolicy; the manager - not a reactive store snapshot - is the
   * authoritative source the memory math reads, so no imperative decision is made
   * off a store value multiple writers can desync.
   */
  private loadPolicy: LoadPolicy = 'balanced';
  /**
   * Model ids the user has approved a memory-override ("Load Anyway") for THIS session.
   * In-memory only (never persisted) so a relaunch starts fresh and asks again. Once a
   * model is in here, its loads skip the gate - the user isn't re-prompted every time it
   * gets evicted (e.g. text↔image↔TTS swaps) and reloaded.
   */
  private readonly sessionOverrides = new Set<string>();

  /** Whether the user already approved a memory override for this model this session. */
  hasSessionOverride(modelId: string | undefined): boolean {
    return !!modelId && this.sessionOverrides.has(modelId);
  }

  /** Record a user-approved override for this model (session-scoped). */
  rememberSessionOverride(modelId: string | undefined): void {
    if (modelId) this.sessionOverrides.add(modelId);
  }

  constructor() {
    // Residency owns the memory-pressure response (single owner of model memory).
    // It used to be scattered - e.g. the Kokoro bridge had its own memoryWarning
    // listener freeing itself. Now one place reclaims idle models on a warning.
    try {
      AppState.addEventListener('memoryWarning', () => {
        this.handleMemoryWarning().catch(() => {});
      });
    } catch {
      /* non-RN env (some tests) - no AppState */
    }
  }

  /** Residents as the pure policy sees them, with a live `canEvict()===false`
   *  treated as pinned so capacity eviction never unloads a model that's in use. */
  private planningResidents(): Resident[] {
    return [...this.residents.values()].map(r => ({
      ...stripUnload(r),
      pinned: r.pinned || (r.canEvict ? !r.canEvict() : false),
    }));
  }

  /**
   * Memory-warning response: reclaim idle SIDECAR models (TTS/STT/embedding) -
   * small and cheap to reload - but never one whose owner vetoes via canEvict()
   * (e.g. TTS is actively playing). Generation models and pinned residents are
   * left alone. This is what the Kokoro bridge's own listener used to do, now
   * centralized so the eviction decision lives in one place.
   */
  async handleMemoryWarning(): Promise<void> {
    // Run under the same FIFO lock as every load/unload: mutating `residents` and
    // driving native unloads concurrently with an in-flight load is exactly the
    // race the lock exists to prevent. The sidecar unloads here don't re-acquire the
    // lock, so this can't deadlock.
    await this.runExclusive('memory-warning', async () => {
      // planningResidents treats an owner's in-use veto as pinned.
      for (const { key } of memoryWarningVictims(this.planningResidents())) {
        const r = this.residents.get(key);
        if (!r) continue;
        logger.log(
          `[ModelResidency] memory warning → reclaiming idle ${r.type} (${key})`,
        );
        await r
          .unload()
          .catch(err =>
            logger.log(
              `[ModelResidency] memory-warning unload ${key} failed:`,
              err,
            ),
          );
        this.residents.delete(key);
      }
    });
  }

  /**
   * Global FIFO lock. Every model load/unload (text, image, whisper, tts,
   * classifier) runs through here, so only ONE heavy model operation touches
   * memory at a time. This is what makes the budget safe to enforce: makeRoomFor
   * + the actual load + register happen atomically, never racing a second load.
   *
   * Re-entrancy rule: an eviction unload (registered via `register`) runs INSIDE
   * a held lock, so it must be the NON-locking internal unload - it must never
   * call runExclusive again, or it deadlocks. Public load/unload methods acquire
   * the lock; the internal `_do…` variants they call do not.
   */
  private opChain: Promise<void> = Promise.resolve();
  /** Set while the holder of the lock gives way: called when anything else asks for it. */
  private holderWanted: (() => void) | null = null;

  async runExclusive<T>(label: string, fn: () => Promise<T>, onWanted?: () => void): Promise<T> {
    this.holderWanted?.();
    const prev = this.opChain;
    let release: () => void = () => {};
    this.opChain = new Promise<void>(resolve => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      this.holderWanted = onWanted ?? null;
      return await fn();
    } finally {
      this.holderWanted = null;
      release();
    }
  }

  /** Force a specific budget (tests / low-memory tuning). null → derive from device RAM. */
  setBudgetOverrideMB(mb: number | null): void {
    this.budgetOverrideMB = mb;
  }

  /**
   * Set the load policy. Called (as an intent) when the user toggles "aggressive
   * model loading" and at boot from the persisted setting. 'aggressive' commits a
   * larger fraction of RAM and a smaller reserve so big models load; the numbers
   * themselves live in the memoryBudget owner, never branched on here.
   */
  setLoadPolicy(policy: LoadPolicy): void {
    this.loadPolicy = policy;
  }

  getLoadPolicy(): LoadPolicy {
    return this.loadPolicy;
  }

  getBudgetMB(): number {
    if (this.budgetOverrideMB != null) return this.budgetOverrideMB;
    // The budget is the device + platform PHYSICAL-RAM cap (a fraction of total RAM).
    //
    // We do NOT min() this with os_proc_available_memory. That metric is the DIRTY
    // (anonymous) memory headroom before jetsam - but llama.cpp mmaps the GGUF, so a
    // model's weights are CLEAN, file-backed pages that the OS pages in/out freely and
    // that do NOT count against the jetsam limit. Budgeting the full model size against
    // the dirty headroom was a category error: it refused an 8GB mmap'd model (whose
    // real dirty cost is ~1-2GB of KV+compute) on a 12GB phone that runs it fine. A
    // GGUF's loadability is bounded by physical RAM (its weights fit as clean pages),
    // which is exactly computeBudgetMB. Floored so a small model always loads.
    const physicalCapMB = computeBudgetMB(
      hardwareService.getTotalMemoryGB() * 1024,
      { policy: this.loadPolicy },
    );
    return Math.round(Math.max(MIN_BUDGET_MB, physicalCapMB));
  }

  /**
   * Budget for loading a SPECIFIC model, branching on its memory characteristic
   * (data, not type): mmap-backed GGUF is bounded by physical RAM only; a dirty
   * (CoreML/ONNX image) model is ALSO bounded by real free RAM (os_proc_available)
   * + what evicting our own resident models would free, so it never loads into swap.
   */
  private budgetForSpec(spec: ResidentSpec): number {
    if (this.budgetOverrideMB != null) return this.budgetOverrideMB;
    // Dirty-memory PRESSURE - the incoming model is dirty, OR a dirty model (CoreML/ONNX
    // image) is already resident. A dirty model's working set/compile spike can't be
    // paged out like clean mmap weights, so while one is present EVERY load (even an
    // mmap sidecar) must also respect real free RAM, or stacking onto the spike jetsams
    // the app. With no dirty pressure, mmap GGUF stays bounded by physical RAM only.
    const residents = this.planningResidents();
    // Aggressive mode holds a smaller real-free-RAM headroom for dirty loads (the
    // lenient safeguard) so e.g. a 3GB LiteRT model the balanced guard rejects on a
    // 12GB phone is allowed through. Still non-zero - never a guaranteed jetsam.
    // Dirty loads read the fresh OS figure on both platforms: Android's physical-budget
    // credit could otherwise admit several GB of anonymous memory against 1GB free.
    return this.admissionBudget({
      totalMB: hardwareService.getTotalMemoryGB() * 1024,
      dirtyPressure: hasDirtyPressure(residents, spec),
      residentMB: residents.reduce((sum, r) => sum + r.sizeMB, 0),
      availableMB: this.freeMemoryMB(spec),
      reserveMB: spec.reserveMB,
    });
  }

  /** The free memory this load is judged on: a picture, and a model that asks for it, read the kernel's own. */
  private freeMemoryMB(spec: Pick<ResidentSpec, 'type' | 'readsKernelMemory'>): number {
    return spec.type === 'image' || spec.readsKernelMemory ? pictureFreeMemoryMB() : hardwareService.getAvailableMemoryGB() * 1024;
  }

  private admissionBudget(input: { totalMB: number; dirtyPressure: boolean; residentMB: number; availableMB: number; reserveMB?: number }): number {
    return admissionBudgetMB({
      physicalCapMB: computeBudgetMB(input.totalMB, { policy: this.loadPolicy }),
      floorMB: MIN_BUDGET_MB,
      dirtyPressure: input.dirtyPressure,
      residentMB: input.residentMB,
      availableMB: input.availableMB,
      headroomMB: input.reserveMB ?? dirtyHeadroomMB(input.totalMB, this.loadPolicy, Platform.OS),
    });
  }

  /**
   * What the load gate would give an image model (dirty memory) before anyone asks for a picture: its own
   * rule, at the free memory a phone like this usually has, or at what it has now when that is more.
   * `freeMB` is the free memory that budget comes from. `reserveMB` is the model's own (ResidentSpec).
   */
  imageBudget(totalMB: number, typicalFreeMB: number, reserveMB?: number): { budgetMB: number; freeMB: number } {
    const typicalMB = this.admissionBudget({ totalMB, dirtyPressure: true, residentMB: 0, availableMB: typicalFreeMB, reserveMB });
    const nowMB = this.budgetForSpec({ key: 'image', type: 'image', sizeMB: 0, dirtyMemory: true, reserveMB });
    const budgetMB = Math.max(typicalMB, nowMB);
    return { budgetMB, freeMB: budgetMB + (reserveMB ?? dirtyHeadroomMB(totalMB, this.loadPolicy, Platform.OS)) };
  }

  getResidents(): Resident[] {
    return [...this.residents.values()].map(stripUnload);
  }

  isResident(key: string): boolean {
    return this.residents.has(key);
  }

  /**
   * Whether `spec` fits the budget alongside everything already resident,
   * WITHOUT evicting anything. Used by the boot preloader so warming a
   * lower-priority model never kicks out a higher-priority one.
   */
  canLoadWithoutEviction(spec: { key: string; sizeMB: number }): boolean {
    return fitsWithoutEviction(this.getResidents(), spec, this.getBudgetMB());
  }

  markUsed(key: string, now: number = Date.now()): void {
    const r = this.residents.get(key);
    if (r) r.lastUsedAt = now;
  }

  /**
   * Register a model that's already loaded elsewhere (e.g. a pinned classifier
   * or a model loaded before the manager existed) so it's accounted for.
   */
  register(
    spec: ResidentSpec,
    unload: UnloadFn,
    now: number = Date.now(),
  ): symbol {
    const registration = Symbol(spec.key);
    this.residents.set(spec.key, { ...spec, lastUsedAt: now, unload });
    this.residentRegistrations.set(spec.key, registration);
    return registration;
  }

  /** Forget a capability-owned resident after that capability has released its native engine. */
  unregister(key: string, registration: symbol): boolean {
    if (this.residentRegistrations.get(key) !== registration) return false;
    this.lastFreedAt = Date.now();
    return this.residentRegistrations.delete(key) && this.residents.delete(key);
  }

  /**
   * Make `spec` resident, evicting others to fit the budget. `load` runs only
   * if the model isn't already resident; `unload` is stored for future eviction.
   */
  /**
   * Evict residents (per the budget + mutual-exclusion policy) to make room for
   * `spec`, WITHOUT loading it. For callers that own the actual load themselves
   * (e.g. activeModelService) but want the manager to enforce memory. Returns
   * the evicted keys.
   */
  /**
   * The eviction plan for `spec`. A model that prefers a copy first tries to fit as one in real free
   * RAM, unloading our other models if that is enough; otherwise it plans as mapped weights (physical
   * RAM). It never waits on the budget: when even that does not fit, everything else is unloaded and
   * it loads mapped. Only the shared fit rule's "Too big" refuses it (the llm pre-load check).
   */
  private planFor(spec: ResidentSpec, residents: Resident[], budgetMB: number, singleModel: boolean) {
    if (!spec.prefersCopy || spec.dirtyMemory) return planEviction(residents, spec, budgetMB, { singleModel });
    if (!spec.startsMapped) {
      const copyPlan = planEviction(residents, spec, this.budgetForSpec({ ...spec, dirtyMemory: true }), { singleModel });
      if (copyPlan.fits) return copyPlan;
    }
    const mappedPlan = planEviction(residents, spec, budgetMB, { singleModel });
    return mappedPlan.fits ? mappedPlan : { ...planEviction(residents, spec, budgetMB, { singleModel: true }), fits: true };
  }

  /**
   * Room for a model that runs alone (a phone video clip): every other model of ours is unloaded
   * first, then the process's real headroom is read and the shared rule decides. Before the unload a
   * resident's registered size is only a guess at what it frees: Gemma 4 E2B counted as 4317 MB, which
   * admitted a clip against more memory than the process has, while with nothing loaded the fixed
   * margin refused one that ran with about 390 MB to spare (iPhone 17 Pro Max, 27 Dec 2026).
   * Nothing is unloaded when even crediting every evictable model in full could not make room.
   */
  private async makeRoomAlone(spec: ResidentSpec): Promise<{ evicted: string[]; fits: boolean; budgetMB: number }> {
    const headroomMB = () => Math.round(hardwareService.getAvailableMemoryGB() * 1024);
    const others = this.planningResidents().filter(r => r.key !== spec.key);
    const evictable = others.filter(r => !r.pinned);
    const creditMB = evictable.reduce((sum, r) => sum + r.sizeMB, 0);
    await this.waitForFreedMemory(() => runsAloneFits(headroomMB() + creditMB, spec.sizeMB));
    const atBestMB = headroomMB() + creditMB;
    if (!runsAloneFits(atBestMB, spec.sizeMB)) {
      logger.log(`[MEM-SM] makeRoomFor ${spec.key} alone sizeMB=${spec.sizeMB} atBestMB=${atBestMB} pinned=[${others.filter(r => r.pinned).map(r => r.key).join(',')}] fits=false`);
      // The number that was compared: the free memory now reads lower while a chat model is still loaded.
      return { evicted: [], fits: false, budgetMB: atBestMB - RUNS_ALONE_MARGIN_MB };
    }
    const { evicted, failed } = await this.unloadEach(evictable);
    if (failed) return { evicted, fits: false, budgetMB: headroomMB() - RUNS_ALONE_MARGIN_MB };
    await this.waitForFreedMemory(() => runsAloneFits(headroomMB(), spec.sizeMB));
    const afterMB = headroomMB();
    const fits = runsAloneFits(afterMB, spec.sizeMB);
    logger.log(`[MEM-SM] makeRoomFor ${spec.key} alone sizeMB=${Math.round(spec.sizeMB)} headroomAfterUnloadMB=${afterMB} marginMB=${RUNS_ALONE_MARGIN_MB} evicted=[${evicted.join(',')}] fits=${fits}`);
    return { evicted, fits, budgetMB: afterMB - RUNS_ALONE_MARGIN_MB };
  }

  /**
   * Unloads each model. One whose native unload rejects still holds its memory, so it stays counted
   * (phantom-freed memory over-commits the next load) and the rest are left alone.
   */
  private async unloadEach(victims: { key: string }[]): Promise<{ evicted: string[]; failed: boolean }> {
    const evicted: string[] = [];
    for (const victim of victims) {
      const reg = this.residents.get(victim.key);
      if (!reg) continue;
      try {
        await reg.unload();
        this.residents.delete(victim.key);
        this.lastFreedAt = Date.now();
        evicted.push(victim.key);
      } catch (err) {
        logger.log(`[ModelResidency] unload ${victim.key} failed:`, err);
        return { evicted, failed: true };
      }
    }
    return { evicted, failed: false };
  }

  /**
   * The system hands an unloaded model's memory back a little later: a clip was refused at 4918 MB just
   * after the unload, on a phone that then had 5252 MB (iPhone 17 Pro Max, 28 Dec 2026). The same goes
   * for a model that has just finished: a clip iOS stopped was refused at 2.6 GB when it went on by
   * itself, and ran when the person tapped Retry moments later (same iPhone, 29 Dec 2026).
   */
  private async waitForFreedMemory(fits: () => boolean): Promise<void> {
    await hardwareService.refreshMemoryInfo().catch(() => {});
    const lateBy = this.lastFreedAt + FREED_MEMORY_WAIT_MS;
    while (Date.now() < lateBy && !fits()) {
      await new Promise<void>(resolve => setTimeout(resolve, FREED_MEMORY_POLL_MS));
      await hardwareService.refreshMemoryInfo().catch(() => {});
    }
  }

  /**
   * A near miss for a model that unloads the others (an Android video clip): unload them, then measure. A
   * resident's registered size is a guess at what it frees. On a OnePlus Nord 5 a clip that needs 5126 MB
   * was refused at 5094 with the chat model counted, and had 5290 once that model was gone (28 Dec 2026).
   */
  private async unloadThenMeasure(
    spec: ResidentSpec, victims: { key: string }[],
  ): Promise<{ evicted: string[]; fits: boolean; budgetMB: number }> {
    const { evicted, failed } = await this.unloadEach(victims);
    if (failed) return { evicted, fits: false, budgetMB: this.budgetForSpec(spec) };
    await this.waitForFreedMemory(() => spec.sizeMB <= this.budgetForSpec(spec));
    const budgetMB = this.budgetForSpec(spec);
    const fits = spec.sizeMB <= budgetMB;
    logger.log(`[MEM-SM] makeRoomFor ${spec.key} near miss sizeMB=${Math.round(spec.sizeMB)} budgetAfterUnloadMB=${Math.round(budgetMB)} evicted=[${evicted.join(',')}] fits=${fits}`);
    return { evicted, fits, budgetMB };
  }

  async makeRoomFor(
    spec: ResidentSpec,
    opts?: { override?: boolean },
  ): Promise<{ evicted: string[]; fits: boolean; budgetMB: number }> {
    // Re-read real free RAM so the decision reflects current pressure, not a stale
    // boot-time snapshot (other apps may have grabbed memory since).
    await hardwareService.refreshMemoryInfo().catch(() => {});
    // Session override: an explicit opts.override (from a fresh "Load Anyway") OR this
    // model already approved earlier this session. Remember an explicit one so the user
    // isn't re-prompted when it's evicted and reloaded during model swaps.
    if (opts?.override) this.rememberSessionOverride(spec.modelId);
    const override = !!opts?.override || this.hasSessionOverride(spec.modelId);
    if (spec.runsAlone && !override) return this.makeRoomAlone(spec);
    const budgetMB = this.budgetForSpec(spec);
    const residents = this.planningResidents();
    // Aggressive policy (or an override) keeps ONE model at a time: evict every evictable
    // resident instead of co-residing whatever fits, so the incoming model gets the
    // maximum RAM. Balanced mode keeps smart co-residency.
    // Conservative = ONE model at a time (evict everything else). Override ("Load Anyway")
    // also evicts everything to free maximum RAM. Aggressive is NOT single-model — it
    // co-resides like balanced, just with a larger RAM budget.
    const singleModel = this.loadPolicy === 'conservative' || override || !!spec.unloadsOthers;
    const plan = this.planFor(spec, residents, budgetMB, singleModel);
    // [MEM-SM] trace (kept forever): the exact numbers behind every fit decision.
    // budgetForSpec already folds in the live os_proc budget under dirty pressure, so
    // there's one owner of the memory math - planEviction enforces it. Also log the raw
    // os_proc figures (available/total) so a refusal is explainable: is real free RAM
    // genuinely low, or is the app footprint bloated?
    const availMB = Math.round(this.freeMemoryMB(spec));
    const totalMB = Math.round(hardwareService.getTotalMemoryGB() * 1024);
    logger.log(
      formatMakeRoomForLine({ spec, budgetMB, availMB, totalMB, residents, plan }),
    );
    // SECOND GATE — the dirty physical ceiling. Aggressive mode's larger RAM fraction is safe for
    // CLEAN (mmap, pageable) weights, but NOT for a DIRTY model whose un-pageable GPU/anonymous
    // pages can't be zram-backed: committing 88% of RAM to dirty pages jetsams. So a dirty model's
    // footprint (the incoming + any dirty residents that STAY) is bounded by the BALANCED physical
    // ceiling regardless of policy — a genuinely-oversized dirty model (9GB on a 12GB phone) is
    // refused even in aggressive (overridable via Load Anyway), while a reasonable dirty model that
    // fits the balanced ceiling still co-resides on aggressive's larger total budget. This is
    // INDEPENDENT of the total-budget check above, so it never changes the clean+dirty swap cases
    // (a large image still evicts a resident text via the total budget).
    const dirtyCeilingMB = computeBudgetMB(totalMB, { policy: 'balanced' });
    // Sum the dirty residents that STAY — excluding the incoming's own same-key entry. On a reload
    // (e.g. an image model re-loaded after a thread change) the incoming REPLACES that resident, so
    // spec.sizeMB below already accounts for its footprint; counting the resident too double-charges
    // the model and wrongly refuses one already sitting in RAM (G4). Mirrors planEviction's
    // alreadyResident rule, which likewise charges the incoming 0 when it's already resident.
    const dirtyCeilingExceeded = exceedsDirtyCeiling(residents, spec, plan, dirtyCeilingMB);

    if (!plan.fits && !override && !dirtyCeilingExceeded && spec.unloadsOthers
      && plan.evict.length > 0 && spec.sizeMB - budgetMB <= NEAR_MISS_MB) {
      return this.unloadThenMeasure(spec, plan.evict);
    }
    if ((!plan.fits || dirtyCeilingExceeded) && !override) {
      // Won't fit even after the planned evictions (total budget OR the dirty ceiling) - DON'T
      // evict (otherwise we'd strand the device with nothing). The caller blocks the load (overridable).
      return { evicted: [], fits: false, budgetMB };
    }
    // Override ("Load Anyway"): the user explicitly accepted the risk (this call or
    // earlier this session). planEviction already collected every evictable resident
    // when !fits, so evicting plan.evict frees the MAXIMUM room. We evict FIRST, then
    // measure - the old predictive floor refused on a PRE-eviction snapshot that credited
    // 0 for evicting a clean/mmap model (dirtyMemory=false), so it under-counted the RAM
    // iOS actually reclaims on unload and refused loads the device could do. That stale
    // estimate is what users defeated with "load a small model, wait, then load the big
    // one" - and why tapping "Load Anyway" still failed.
    if (!plan.fits && override) {
      logger.log(formatOverrideForcingLine(spec.key, plan.evict));
    }
    const { evicted: actuallyEvicted, failed: unloadFailed } = await this.unloadEach(plan.evict);
    if (unloadFailed) {
      return { evicted: actuallyEvicted, fits: false, budgetMB };
    }
    // Survival floor: even an override can't cross physics. Now that the evictions have
    // ACTUALLY happened (iOS has reclaimed the unloaded pages), re-read real free RAM and
    // refuse only if the true post-eviction free RAM, minus this model's own dirty
    // footprint, is still below the absolute floor - a load past that point takes a jetsam
    // SIGKILL (uncatchable) mid-load. This is the real physics guard; measuring after the
    // real unload (not predicting) is what stops the false refusals.
    if (override) {
      // Load Anyway is unconditional: the user explicitly accepted the risk, so we evict
      // everything else (via singleModel above) to free maximum RAM and load — NO survival
      // floor, NO refusal. The UI frames it as "not recommended, but you can try".
      logger.log(formatOverrideForcedLine(spec.key, plan.evict));
    }
    return { evicted: actuallyEvicted, fits: true, budgetMB };
  }

  async ensureResident(
    spec: ResidentSpec,
    handlers: { load: () => Promise<void>; unload: UnloadFn },
    now: number = Date.now(),
  ): Promise<EnsureResult> {
    const { evicted, fits } = await this.makeRoomFor(spec);

    if (this.residents.has(spec.key)) {
      this.markUsed(spec.key, now);
      return { loaded: false, evicted };
    }

    // Honor the fit verdict: a model that does not fit must NOT be loaded (the caller
    // used to invoke the gate then load regardless — the STT/OOM bug class).
    if (!fits) {
      return { loaded: false, evicted };
    }

    await handlers.load();
    this.residents.set(spec.key, {
      ...spec,
      lastUsedAt: now,
      unload: handlers.unload,
    });
    return { loaded: true, evicted };
  }

  /** Forget a resident the owner has already unloaded (no unload call). */
  release(key: string): void {
    this.residents.delete(key);
  }

  /** Eject a single resident and ACTUALLY unload it from RAM (unlike release(), which only forgets the
   *  accounting). Used by the model selector's per-model Eject. Runs under the FIFO lock like every other
   *  load/unload. Returns true if a resident was found and ejected. */
  async evictByKey(key: string): Promise<boolean> {
    return this.runExclusive(`evict:${key}`, async () => {
      const r = this.residents.get(key);
      if (!r) return false;
      if (r.canEvict && !r.canEvict()) return false;
      try {
        await r.unload();
      } catch (err) {
        logger.log(`[ModelResidency] evict ${key} unload failed:`, err);
        return false;
      }
      this.residents.delete(key);
      logger.log(`[ModelResidency] evicted ${r.type} (${key}) by user request`);
      return true;
    });
  }

  /**
   * A generation turn is starting: the mic (STT/Whisper) model is idle while the
   * LLM runs, and its RAM is better spent on the LLM's inference working set (which
   * the file-size budget doesn't capture). On a memory-tight device, free it so the
   * generation working set doesn't tip the app past the jetsam limit (the 4GB
   * resend OOM). STT reloads on the next record. Roomy devices keep it warm.
   * Centralizes the "evict idle audio sidecar for generation" decision here.
   */
  async reclaimSttForGeneration(): Promise<void> {
    // Best-effort memory optimization in the generation hot path - must NEVER throw
    // into it (e.g. if the hardware service isn't available). Bail quietly instead.
    let totalGB: number;
    try {
      totalGB = hardwareService.getTotalMemoryGB();
    } catch {
      return;
    }
    if (!freesIdleSpeechForGeneration(totalGB * 1024)) return; // roomy: keep STT warm
    if (!this.residents.has('whisper')) return;
    // Serialize with load/unload: this fires on the generation hot path (every send /
    // regenerate), so without the lock it can race an in-flight whisper load and desync
    // the residents map. whisper's unload doesn't re-acquire the lock, so no deadlock.
    await this.runExclusive('reclaim:stt', async () => {
      const w = this.residents.get('whisper');
      if (!w) return; // reclaimed by another op while we waited for the lock
      if (w.canEvict && !w.canEvict()) return; // in use (e.g. finalizing a transcription) - owner vetoes
      logger.log(
        '[ModelResidency] reclaiming idle STT for generation turn (memory-tight)',
      );
      try {
        await w.unload();
        this.residents.delete('whisper');
      } catch (err) {
        // Native unload REJECTED — whisper still holds its RAM. Keep it counted resident so
        // the next load sizes against real (not phantom-freed) memory rather than OOMing.
        logger.log('[ModelResidency] STT reclaim failed:', err);
      }
    });
  }

  /** Test helper. */
  _reset(): void {
    this.residents.clear();
    this.residentRegistrations.clear();
    this.budgetOverrideMB = null;
    this.lastFreedAt = 0;
    this.opChain = Promise.resolve();
    this.sessionOverrides.clear();
  }
}

export const modelResidencyManager = new ModelResidencyManager();
;
