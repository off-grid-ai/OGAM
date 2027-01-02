/**
 * ModelResidencyManager
 *
 * Which models this app holds in memory, and the one turn at a time in which they load and unload. Whether a model
 * fits, what goes first and how long to wait for memory are OGAI-E's (makeRoom); the app keeps the loading mode and
 * the "Load Anyway" the person chose, and lets a model go when told to. Load and unload are injected by the caller.
 *
 * See docs/design/MODEL_ROUTING.md §5.1–5.2.
 */
import { AppState } from 'react-native';
import {
  fitsBesideOthers,
  freesIdleSpeechForGeneration,
  makeRoom,
  memoryWarningVictims,
  pictureRoom,
  type LoadingMode,
  type ModelHolder,
  type Resident,
  type Room,
} from '@ogai/react-native';
import { hardwareService } from '../hardware';
import { pictureFreeMemoryMB } from '../pictureFreeMemory';
import logger from '../../utils/logger';
import { UnloadFn, RegisteredResident, ResidentSpec, EnsureResult, stripUnload } from './residents';

class ModelResidencyManager {
  private readonly residents = new Map<string, RegisteredResident>();
  private readonly residentRegistrations = new Map<string, symbol>();
  private budgetOverrideMB: number | null = null;
  /** When a model last let go of its memory: the system may still be handing it back. */
  private lastFreedAt = 0;
  /**
   * What an unloaded LiteRT model took and iOS still counts against the app, and the free memory at that moment.
   * Apple's allocator keeps freed memory: 1.2 GB after Qwen 3.5 0.8B, with 7 MB of it in use. iOS takes it back before
   * it says an app is over its limit (xnu task_footprint_exceeded), but reads it as used until then, so a clip was
   * refused that then ran (iPhone 17 Pro Max, 2 Jan 2027). Any model that loads beside others ends this. A clip does not:
   * what it leaves of this memory, the next clip can have.
   */
  private heldBack: { mb: number; freeMB: number } | null = null;
  /** The last reading for a clip: what iOS still gives the app, and the pages the whole phone can hand out. */
  private iPhoneFree: { appMB: number | null; phoneMB: number } = { appMB: null, phoneMB: Infinity };
  /**
   * Current load policy (single owner). The View (settings screen) dispatches an
   * intent via setLoadPolicy; the manager - not a reactive store snapshot - is the
   * authoritative source the memory math reads, so no imperative decision is made
   * off a store value multiple writers can desync.
   */
  private loadPolicy: LoadingMode = 'balanced';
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
        await this.unload(r)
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

  /** The loading mode the person chose: from Settings, and at start from what was saved. */
  setLoadPolicy(policy: LoadingMode): void {
    this.loadPolicy = policy;
  }

  getLoadPolicy(): LoadingMode {
    return this.loadPolicy;
  }

  /** An unloaded LiteRT model's memory that iOS has not handed back (MB, measured around its load and unload). */
  noteHeldBack(freeMB: number, mb: number): void {
    this.heldBack = mb > 0 ? { mb, freeMB } : null;
  }

  /** What iOS gives the app now. What came back of the held back memory is in that, so it is not held back any more. */
  private async readAppFreeMB(): Promise<number | null> {
    const freeMB = (await hardwareService.getProcessMemory())?.availableMB || null;
    if (freeMB && this.heldBack && freeMB > this.heldBack.freeMB)
      this.heldBack = { mb: Math.max(0, this.heldBack.mb - (freeMB - this.heldBack.freeMB)), freeMB };
    return freeMB;
  }

  /** What iOS gives the app and the held back memory: what a model that loads now can use. */
  async freeWithHeldBackMB(): Promise<number | null> {
    const freeMB = await this.readAppFreeMB();
    return freeMB && freeMB + (this.heldBack?.mb ?? 0);
  }

  /**
   * Every unload goes through here: what a model that loaded before the memory was held back gives back is its own. A
   * model that runs alone loaded after it and reused it, so what comes back then is the held back memory too.
   */
  private async unload({ unload, sizeMB, runsAlone }: RegisteredResident & Pick<ResidentSpec, 'runsAlone'>): Promise<void> {
    const before = !runsAlone && this.heldBack && await this.readAppFreeMB();
    await unload();
    if (!before || !this.heldBack) return;
    const after = (await hardwareService.getProcessMemory())?.availableMB ?? 0;
    // Never more than its size: the rest can only be held back memory on its way back.
    this.heldBack.freeMB += Math.min(Math.max(0, after - before), sizeMB);
  }

  /**
   * The same for a model that runs alone (an iPhone clip): it has the held back memory too. That only raises the app's
   * own limit, so the whole phone's free pages still count: short of those, iOS ends the app.
   */
  private holderAlone(): ModelHolder {
    const holder = this.holder();
    return {
      ...holder,
      // What a model gives back, and holds back, is what its load took. Qwen 3.5 0.8B counted as 2.1 GB and took 3.2, so
      // a second clip in its chat was refused with the model still loaded (iPhone 17 Pro Max, 2 Jan 2027).
      held: () => holder.held().map(model => ({ ...model, sizeMB: Math.max(model.sizeMB, this.residents.get(model.key)?.tookMB ?? 0) })),
      freeMB: () => {
        const { system, kernel } = holder.freeMB();
        const { appMB, phoneMB } = this.iPhoneFree;
        return { system: appMB && this.heldBack ? Math.min(appMB + this.heldBack.mb, phoneMB) : system, kernel };
      },
      refresh: async () => {
        await holder.refresh();
        const phone = await hardwareService.getSystemAvailableBytes();
        this.iPhoneFree = { appMB: await this.readAppFreeMB(), phoneMB: phone === null ? Infinity : phone / (1024 * 1024) };
      },
    };
  }

  /** What OGAI-E asks of the app while it makes room. */
  private holder(): ModelHolder {
    return {
      mode: this.loadPolicy,
      held: () => this.planningResidents(),
      unload: key => this.letGo(key),
      freedAt: () => this.lastFreedAt,
      totalMB: () => hardwareService.getTotalMemoryGB() * 1024,
      freeMB: () => ({ system: hardwareService.getAvailableMemoryGB() * 1024, kernel: pictureFreeMemoryMB() }),
      refresh: () => hardwareService.refreshMemoryInfo().then(() => undefined, () => undefined),
      ...(this.budgetOverrideMB == null ? {} : { limitMB: this.budgetOverrideMB }),
      log: line => logger.log(`[MEM-SM] ${line}`),
    };
  }

  /** What a picture model would be given on a phone of this size with this much memory free, or now if that is more. */
  imageBudget(totalMB: number, typicalFreeMB: number, reserveMB?: number): { budgetMB: number; freeMB: number } {
    return pictureRoom({ totalMB, freeMB: typicalFreeMB, ...(reserveMB === undefined ? {} : { reserveMB }) }, this.holder());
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
    return fitsBesideOthers(spec, this.holder());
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
    if (!spec.runsAlone) this.heldBack = null;
    this.residentRegistrations.set(spec.key, registration);
    return registration;
  }

  /** Forget a capability-owned resident after that capability has released its native engine. */
  unregister(key: string, registration: symbol): boolean {
    if (this.residentRegistrations.get(key) !== registration) return false;
    this.lastFreedAt = Date.now();
    return this.residentRegistrations.delete(key) && this.residents.delete(key);
  }

  /** Unload one model. One whose native unload fails still holds its memory, so it stays counted. */
  private async letGo(key: string): Promise<boolean> {
    try {
      const resident = this.residents.get(key);
      if (resident) await this.unload(resident);
    } catch (err) {
      logger.log(`[ModelResidency] unload ${key} failed:`, err);
      return false;
    }
    this.residents.delete(key);
    this.lastFreedAt = Date.now();
    return true;
  }

  /**
   * Room for a model, before its caller loads it: OGAI-E says whether it fits and which others go. An override is
   * remembered, so the person is not asked again when the model went for another one and comes back.
   */
  async makeRoomFor(spec: ResidentSpec, opts?: { override?: boolean }): Promise<Room> {
    if (opts?.override) this.rememberSessionOverride(spec.modelId);
    return makeRoom(spec, spec.runsAlone ? this.holderAlone() : this.holder(), { force: !!opts?.override || this.hasSessionOverride(spec.modelId) });
  }

  /** Load a model unless it is in memory already or does not fit. `unload` is kept for when it has to go. */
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
    this.heldBack = null;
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
        await this.unload(r);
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
        await this.unload(w);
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
    this.heldBack = null;
    this.iPhoneFree = { appMB: null, phoneMB: Infinity };
    this.opChain = Promise.resolve();
    this.sessionOverrides.clear();
  }
}

export const modelResidencyManager = new ModelResidencyManager();
;
