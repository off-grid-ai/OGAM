// ActiveModelService — THE ONLY PLACE models should be loaded/unloaded from.
import { llmService } from '../llm';
import { liteRTService } from '../litert';
import { getActiveEngineService } from '../engines';
import { localDreamGeneratorService as onnxImageGeneratorService } from '../localDreamGenerator';
import { hardwareService } from '../hardware';
import { modelResidencyManager } from '../modelResidency';
import { startsInLowMemory } from '../lowMemoryLoads';
import { ModelTooBigForPhoneError, OverridableMemoryError, ImageModelIncompleteError } from '../modelLoadErrors';
import { validateImageModelDir } from '../imageModelIntegrity';
import { remoteServerManager } from '../remoteServerManager';
import { useAppStore, useRemoteServerStore } from '../../stores';
import logger from '../../utils/logger';
import {
  createSelectedTextModelResolver,
  selectedTextModelIdOf,
} from './selectedTextModel';
import { activeModelSnapshot } from './snapshot';
import { isLiteRTModel, type DownloadedModel, type ONNXImageModel } from '../../types';
import type {
  ActiveModelInfo,
  ResourceUsage,
  ModelType,
  MemoryCheckResult,
  ModelChangeListener,
} from './types';
import {
  checkMemoryForModel as _checkMemoryForModel,
  checkMemoryForDualModel as _checkMemoryForDualModel,
  getCurrentlyLoadedMemoryGB as _getCurrentlyLoadedMemoryGB,
  estimateTextModelMemoryMB,
  textPrefersCopy,
} from './memory';
import { doLoadTextModel, doLoadImageModel, checkImageModelCanLoad } from './loaders';
import { modelSelected, trackModelLoad } from '../analytics/analytics';
import { downloadedModelFacts, imageModelFacts } from '../analytics/modelFacts';
import {
  getResourceUsage as _getResourceUsage,
  syncWithNativeState as _syncWithNativeState,
} from './utils';

/** Our models in memory right now, for the load and crash records. */
const residentKeys = (): string =>
  modelResidencyManager.getResidents().map(resident => resident.key).join(',') || 'none';

/** `utility`: a side-task load (the intent classifier) that borrows the engine without becoming the chat model. */
type TextLoadOptions = { override?: boolean; utility?: boolean };

class ActiveModelService {
  private readonly listeners: Set<ModelChangeListener> = new Set();
  private readonly loadingState = { text: false, image: false };
  private loadedTextModelId: string | null = null;
  private loadedImageModelId: string | null = null;
  private loadedImageModelThreads: number | null = null;
  private textLoadPromise: Promise<void> | null = null;
  /** Resolves the selection against the downloaded list, tolerating a rebuilt id (see resolveModel). */
  private readonly selectedTextModel = createSelectedTextModelResolver({
    read: () => {
      const store = useAppStore.getState();
      return { models: store.downloadedModels, selectedId: store.activeModelId };
    },
    warn: message => logger.warn(message),
  });
  private imageLoadPromise: Promise<void> | null = null;
  /** The SINGLE writer for the loaded-text-model id: keeps the private field and the reactive store
   *  projection (loadedTextModelId) in lockstep, so every surface reads one truth for "currently loaded". */
  private setLoadedText(id: string | null): void {
    this.loadedTextModelId = id;
    useAppStore.getState().setLoadedTextModelId(id);
  }
  /** The SINGLE writer for the loaded-image-model id, kept in lockstep with its store projection. */
  private setLoadedImage(id: string | null): void {
    this.loadedImageModelId = id;
    useAppStore.getState().setLoadedImageModelId(id);
  }
  /**
   * The selected text model, resolved. The ONE answer to "which text model is chosen", so no surface
   * repeats the lookup and none of them can disagree about it.
   */
  resolveSelectedTextModel(): DownloadedModel | null {
    return this.selectedTextModel();
  }

  /** The id to load for a turn (see selectedTextModelIdOf for why the order matters). */
  selectedTextModelId(): string | null {
    return selectedTextModelIdOf(useAppStore.getState());
  }

  getActiveModels(): ActiveModelInfo {
    return activeModelSnapshot({
      textModel: this.resolveSelectedTextModel(),
      imageModel:
        useAppStore
          .getState()
          .downloadedImageModels.find(
            m => m.id === useAppStore.getState().activeImageModelId,
          ) ?? null,
      textIsLoaded: llmService.isModelLoaded() || liteRTService.isModelLoaded(),
      imageIsLoaded: this.loadedImageModelId != null,
      loading: this.loadingState,
    });
  }

  hasAnyModelLoaded(): boolean {
    const info = this.getActiveModels();
    return info.text.isLoaded || info.image.isLoaded;
  }
  /**
   * Whether the currently-active text model accepts audio input directly (no
   * Whisper STT needed). Engine-aware dispatch lives here so UI/hooks never
   * branch on engine type: LiteRT reports via its loaded model's audio flag,
   * llama.cpp via the multimodal projector's reported audio support.
   */
  supportsAudioInput(): boolean {
    const store = useAppStore.getState();
    const model = store.downloadedModels.find(m => m.id === store.activeModelId);
    if (!model) return false;
    if (isLiteRTModel(model)) {
      // The one loaded may still be the model picked before this one.
      return liteRTService.getLoadedModelPath() === model.filePath && liteRTService.supportsAudio();
    }
    return llmService.isModelLoaded() && !!llmService.getMultimodalSupport()?.audio;
  }
  /**
   * A switch the person cancelled (the new model did not fit): the selection goes back to the model
   * that is still loaded, so the chat keeps answering with it instead of retrying a load that cannot
   * fit on every send. No loaded model: the selection is left as it is.
   */
  keepLoadedTextModelSelected(): void {
    const loaded = this.loadedTextModelId;
    const store = useAppStore.getState();
    // The classifier can still be resident after a side task; it is kept as the chat pick only when the
    // person picked it (lastTextModelId is written by real picks only).
    if (loaded === store.settings.classifierModelId && store.lastTextModelId !== loaded) return;
    if (loaded && store.activeModelId !== loaded) this.markSelected(loaded);
  }
  /**
   * Runs `work` on a utility text model (the image-intent classifier) without making it the person's
   * chat model. Loading goes through the one text loader, which records what it loads as the
   * selection; with no chat model loaded (a switch the memory gate refused) nothing restored that, so
   * the classifier became the chat model and answered the next turn under the chosen model's name.
   * The chat model that was selected is loaded back, and the selection is put back as it was.
   */
  async withUtilityTextModel<T>(modelId: string, work: () => Promise<T>): Promise<T> {
    const before = useAppStore.getState();
    const selection = { activeModelId: before.activeModelId, lastTextModelId: before.lastTextModelId };
    const chatModelId = this.resolveSelectedTextModel()?.id ?? null;
    try {
      // Inside the try: a failed or partial load still gets its selection put back.
      await this.loadTextModel(modelId, undefined, { utility: true });
      return await work();
    } finally {
      try {
        if (chatModelId && chatModelId !== modelId) await this.loadTextModel(chatModelId);
      } finally {
        const store = useAppStore.getState();
        store.setActiveModelId(selection.activeModelId);
        store.setLastTextModelId(selection.lastTextModelId);
      }
    }
  }
  getLoadedModelIds(): {
    textModelId: string | null;
    imageModelId: string | null;
  } {
    return {
      textModelId: this.loadedTextModelId,
      imageModelId: this.loadedImageModelId,
    };
  }
  getPerformanceStats() {
    return llmService.getPerformanceStats();
  }
  /**
   * Whether `modelId` is the currently-loaded text model. Engine-aware: LiteRT
   * models live in liteRTService, llama/GGUF models in llmService. Checking only
   * llmService reported a loaded LiteRT model as not-loaded, so the fast path
   * below missed and re-loaded it (unload+load) every time the chat called
   * loadTextModel — the "second loader" seen only for LiteRT models.
   */
  private isTextModelCurrent(modelId: string): boolean {
    if (this.loadedTextModelId !== modelId) return false;
    const model = useAppStore.getState().downloadedModels.find(m => m.id === modelId);
    return model && isLiteRTModel(model)
      ? liteRTService.isModelLoaded()
      : llmService.isContextUsable(); // a context that stopped answering is reloaded, not reused
  }

  async loadTextModel(
    modelId: string,
    timeoutMs: number = 120000,
    opts?: TextLoadOptions,
  ): Promise<void> {
    // Fast path — model already loaded (no lock; just sync the store).
    if (this.isTextModelCurrent(modelId)) {
      const store = useAppStore.getState();
      if (!opts?.utility && store.activeModelId !== modelId) {
        store.setActiveModelId(modelId);
      }
      return;
    }
    // Everything else goes through the residency manager's global lock so no two
    // model operations ever touch memory at once (the single load gateway).
    await modelResidencyManager.runExclusive(`load:text:${modelId}`, () =>
      this.doLoadTextModelLocked(modelId, timeoutMs, opts),
    );
  }
  private async doLoadTextModelLocked(
    modelId: string,
    timeoutMs: number,
    opts?: TextLoadOptions,
  ): Promise<void> {
    // Re-check after acquiring — a queued call may have loaded it already.
    if (this.isTextModelCurrent(modelId)) {
      const store = useAppStore.getState();
      if (!opts?.utility && store.activeModelId !== modelId) {
        store.setActiveModelId(modelId);
      }
      return;
    }
    const store = useAppStore.getState();
    const model = store.downloadedModels.find(m => m.id === modelId);
    if (!model) {
      throw new Error('Model not found');
    }
    await trackModelLoad(
      { ...downloadedModelFacts(model, store.settings), residents: residentKeys() },
      () => this.loadFoundTextModel(model, modelId, timeoutMs, opts),
      () => (model.engine === 'llama' ? { low_memory: llmService.isLowMemoryMode() } : {}),
    );
  }
  private async loadFoundTextModel(
    model: DownloadedModel,
    modelId: string,
    timeoutMs: number,
    opts?: TextLoadOptions,
  ): Promise<void> {
    const store = useAppStore.getState();
    // Use estimated runtime RAM (file size + overhead), not just file size,
    // so the residency budget reflects the model's real memory footprint.
    // GPU-aware overhead: a GPU/NPU backend adds working buffers in system RAM the flat CPU 1.5× misses.
    const textSizeMB = await estimateTextModelMemoryMB(model);
    // LiteRT weights + KV are dirty/accelerator memory → gated on REAL free RAM (mmap GGUF
    // stays clean/physical-cap). Derived once so makeRoomFor and register agree.
    const textIsDirty = isLiteRTModel(model);
    const prefersCopy = await textPrefersCopy(model);
    const textSpec = {
      key: 'text', type: 'text' as const, modelId, sizeMB: textSizeMB, dirtyMemory: textIsDirty, readsKernelMemory: textIsDirty, prefersCopy,
      // A model that died loading as a copy loads mapped from the start (llm.ts): no room is made for a copy.
      startsMapped: prefersCopy && await startsInLowMemory(model.filePath),
    };
    // Residency manager is authoritative: evict other generation models to fit the budget.
    // Evicted unloads are the non-locking internal variants (we hold the lock), so no deadlock.
    const room = await modelResidencyManager.makeRoomFor(textSpec, { override: opts?.override });
    // First refusal is OVERRIDABLE ("Load Anyway"); a refusal UNDER override is a hard limit → plain Error.
    if (!room.fits) {
      // A LiteRT model is refused on what free RAM can spare (budgetMB already holds back the OS
      // headroom), so the two numbers say how far off the phone is. They are quoted only when they
      // plainly disagree, so the copy can never say the model fits while refusing it.
      const needGB = (textSizeMB / 1024).toFixed(1);
      const spareGB = (room.budgetMB / 1024).toFixed(1);
      const shortfall = textIsDirty && Number(needGB) > Number(spareGB)
        ? `: it needs about ${needGB} GB and the phone can spare ${spareGB} GB right now`
        : '';
      throw opts?.override
        ? new Error(`Not enough free memory to load this model, even after freeing other models${shortfall}. Close other apps or choose a smaller model.`)
        : new OverridableMemoryError(`Not enough free memory to load this model${shortfall}. Close other apps or choose a smaller model.`);
    }
    this.loadingState.text = true;
    this.notifyListeners();
    this.textLoadPromise = doLoadTextModel({
      model,
      modelId,
      store,
      timeoutMs,
      override: !!opts?.override || modelResidencyManager.hasSessionOverride(modelId),
      loadedTextModelId: this.loadedTextModelId,
      recordSelection: opts?.utility ? () => {} : id => useAppStore.getState().setActiveModelId(id),
      onLoaded: id => {
        this.setLoadedText(id);
        useAppStore.getState().setTextModelEvicted(false); // loaded → clear any prior eviction
        modelResidencyManager.register(
          // Loaded as a copy (not in low-memory mode), the weights are dirty memory from now on.
          { ...textSpec, dirtyMemory: textSpec.dirtyMemory || (textSpec.prefersCopy && !llmService.isLowMemoryMode()) },
          () => this.doUnloadTextModelLocked(true), // eviction keeps the selection
        );
      },
      onError: () => {
        this.setLoadedText(null);
      },
      onFinally: () => {
        this.loadingState.text = false;
        this.textLoadPromise = null;
        this.notifyListeners();
      },
    });
    await this.textLoadPromise;
  }
  /**
   * The ONE owner of the "active text model" write. Selecting a model MARKS it active (the load is
   * deferred to the first message); this is the single place a selection is recorded, so the View
   * dispatches this intent instead of poking the store — presentation holds no authoritative state.
   * activeModelId is then set from exactly three places, all here in the service: select (this),
   * load-success (loaders), and cleared on load-failure/unload — so it can never drift from reality.
   */
  selectTextModel(modelId: string): void {
    if (useAppStore.getState().activeModelId !== modelId) modelSelected('text', modelId);
    this.markSelected(modelId);
  }
  /** Record the selection without reporting it: a cancelled switch going back is not a pick. */
  private markSelected(modelId: string): void {
    const store = useAppStore.getState();
    store.setActiveModelId(modelId);
    store.setLastTextModelId(modelId); // remembered choice → routing reloads it on demand after eviction
  }
  async unloadTextModel(keepSelection = false): Promise<void> {
    await modelResidencyManager.runExclusive('unload:text', () =>
      this.doUnloadTextModelLocked(keepSelection),
    );
  }
  /**
   * Non-locking unload core. Safe to call from inside a held lock (eviction).
   * `keepSelection` is true for residency EVICTION: free the RAM but keep the
   * model SELECTED (activeModelId) so the UI still shows it and it reloads on
   * demand — clearing the selection here is what made chat fall back to "Load a
   * model" and thrash. A user-initiated unload passes false to fully deselect.
   */
  private async doUnloadTextModelLocked(keepSelection = false): Promise<void> {
    if (this.textLoadPromise !== null) {
      await this.textLoadPromise;
    }
    const storeActiveModelId = useAppStore.getState().activeModelId;
    // Unload the ACTIVE engine (was llama-only → a LiteRT eviction never freed native memory).
    const isNativeLoaded = getActiveEngineService()?.isModelLoaded() ?? false;
    if (!storeActiveModelId && !this.loadedTextModelId && !isNativeLoaded) {
      return;
    }
    this.loadingState.text = true;
    this.notifyListeners();
    try {
      if (isNativeLoaded) await getActiveEngineService()?.unloadModel();
      this.setLoadedText(null);
      // Eviction (keepSelection) keeps the selection & flags "tap to continue"; user unload clears both.
      if (keepSelection) { if (isNativeLoaded) useAppStore.getState().setTextModelEvicted(true); }
      else { useAppStore.getState().setActiveModelId(null); useAppStore.getState().setTextModelEvicted(false); }
      modelResidencyManager.release('text');
    } finally {
      this.loadingState.text = false;
      this.notifyListeners();
    }
  }
  async loadImageModel(
    modelId: string,
    timeoutMs: number = 180000,
    opts?: { override?: boolean },
  ): Promise<void> {
    await modelResidencyManager.runExclusive(`load:image:${modelId}`, () =>
      this.doLoadImageModelLocked(modelId, timeoutMs, opts),
    );
  }
  private async doLoadImageModelLocked(
    modelId: string,
    timeoutMs: number,
    opts?: { override?: boolean },
  ): Promise<void> {
    // Hydrate real device RAM BEFORE the compute-path decision. preferGpuForImageGen()
    // and estimateImageModelRam() read getTotalMemoryGB(), which returns a 4GB fallback
    // until the cache is populated — on a cold start that misclassifies an 8GB iOS 26
    // device as ANE (the path that fails outright there). Awaiting hydration first makes
    // the GPU/ANE choice + RAM estimate use the true total.
    await hardwareService.getDeviceInfo();
    const store = useAppStore.getState();
    const imageThreads = store.settings?.imageThreads ?? 4;
    const needsThreadReload =
      this.loadedImageModelId === modelId &&
      this.loadedImageModelThreads !== imageThreads;
    if (this.loadedImageModelId === modelId) {
      const isLoaded = await onnxImageGeneratorService.isModelLoaded();
      if (isLoaded && !needsThreadReload) {
        if (store.activeImageModelId !== modelId) {
          store.setActiveImageModelId(modelId);
        }
        return;
      }
    }
    const model = store.downloadedImageModels.find(m => m.id === modelId);
    if (!model) {
      throw new Error('Model not found');
    }
    await trackModelLoad({ ...imageModelFacts(model), residents: residentKeys() }, () =>
      this.loadFoundImageModel(model, modelId, imageThreads, needsThreadReload, timeoutMs, opts),
    );
  }
  // eslint-disable-next-line max-params
  private async loadFoundImageModel(
    model: ONNXImageModel,
    modelId: string,
    imageThreads: number,
    needsThreadReload: boolean,
    timeoutMs: number,
    opts?: { override?: boolean },
  ): Promise<void> {
    const store = useAppStore.getState();
    // Integrity gate (B): a partial extraction crashes the native server as a misleading "backend unsupported" — throw typed error so the UI says "re-download".
    if (model.backend === 'mnn' || model.backend === 'qnn') {
      const integ = await validateImageModelDir(model.modelPath, model.backend);
      if (!integ.complete) throw new ImageModelIncompleteError(integ.missing);
    }
    const check = await checkImageModelCanLoad(modelId, model, opts);
    if (!check.canLoad) {
      if (check.tooBig) throw new ModelTooBigForPhoneError(check.error ?? 'This model is too big for this phone.');
      throw check.overridable
        ? new OverridableMemoryError(check.error ?? 'Not enough memory to load this model.')
        : new Error(check.error);
    }
    this.loadingState.image = true;
    this.notifyListeners();
    this.imageLoadPromise = doLoadImageModel({
      model,
      modelId,
      imageThreads,
      needsThreadReload,
      cpuOnly: false,
      preferGpu: hardwareService.preferGpuForImageGen(),
      store,
      timeoutMs,
      loadedImageModelId: this.loadedImageModelId,
      onLoaded: (id, threads) => {
        this.setLoadedImage(id);
        this.loadedImageModelThreads = threads;
        modelResidencyManager.register(
          // dirtyMemory: a resident CoreML/ONNX image model's working set can't be paged
          // out like clean mmap weights — its presence must gate other loads on live
          // os_proc RAM (budgetForSpec dirty-pressure), or a sidecar stacks onto its
          // generation spike and jetsams the app. Without this flag the resident-dirty
          // arm of the gate is a no-op.
          { key: 'image', type: 'image', dirtyMemory: true, canEvict: () => !onnxImageGeneratorService.isGenerating(), sizeMB: Math.round((hardwareService.estimateImageModelRam(model) || 0) / (1024 * 1024)) },
          () => this.doUnloadImageModelLocked(true), // eviction keeps the selection
        );
      },
      onError: () => {
        this.setLoadedImage(null);
        this.loadedImageModelThreads = null;
      },
      onFinally: () => {
        this.loadingState.image = false;
        this.imageLoadPromise = null;
        this.notifyListeners();
      },
    });
    await this.imageLoadPromise;
  }
  async unloadImageModel(keepSelection = false): Promise<void> {
    await modelResidencyManager.runExclusive('unload:image', () =>
      this.doUnloadImageModelLocked(keepSelection),
    );
  }
  /**
   * Non-locking unload core. Safe to call from inside a held lock (eviction).
   * `keepSelection` true for residency eviction (free RAM, keep the model
   * selected so it reloads on demand); false for a user-initiated unload.
   */
  private async doUnloadImageModelLocked(keepSelection = false): Promise<void> {
    if (this.imageLoadPromise !== null) {
      await this.imageLoadPromise;
    }
    const store = useAppStore.getState();
    const isNativeLoaded = await onnxImageGeneratorService.isModelLoaded();
    if (
      !store.activeImageModelId &&
      !this.loadedImageModelId &&
      !isNativeLoaded
    ) {
      return;
    }
    this.loadingState.image = true;
    this.notifyListeners();
    try {
      if (isNativeLoaded) {
        if (!(await onnxImageGeneratorService.unloadModel())) {
          throw new Error('The image model is still in use and could not be unloaded.');
        }
      }
      this.setLoadedImage(null);
      this.loadedImageModelThreads = null;
      if (!keepSelection) {
        store.setActiveImageModelId(null);
      }
      modelResidencyManager.release('image');
    } finally {
      this.loadingState.image = false;
      this.notifyListeners();
    }
  }
  async unloadAllModels(keepSelection = false): Promise<{ textUnloaded: boolean; imageUnloaded: boolean }> {
    const store = useAppStore.getState();
    const results = { textUnloaded: false, imageUnloaded: false };
    const hasTextModel =
      !!store.activeModelId ||
      !!this.loadedTextModelId ||
      !!getActiveEngineService()?.isModelLoaded();
    const hasImageModel =
      !!store.activeImageModelId || !!this.loadedImageModelId;
    if (hasTextModel) {
      try {
        await this.unloadTextModel(keepSelection);
        results.textUnloaded = true;
      } catch {
        /* partial */
      }
    }
    if (hasImageModel) {
      try {
        await this.unloadImageModel(keepSelection);
        results.imageUnloaded = true;
      } catch {
        /* partial */
      }
    }
    return results;
  }
  /**
   * Free ALL model memory: unload local text+image AND disconnect any remote model.
   * THE single owning side-effect for "Eject All" — every screen dispatches this
   * instead of re-implementing the unload sequence (which is how one screen wired it
   * and another stubbed it). Returns how many models were unloaded. Logged for the
   * [MODEL-SM] trace.
   */
  async ejectAll(): Promise<{ count: number }> {
    const remote = useRemoteServerStore.getState();
    const hasRemote = !!(remote.activeRemoteTextModelId || remote.activeRemoteImageModelId);
    logger.log(`[MODEL-SM] ejectAll → start hasRemote=${hasRemote}`);
    // Eject = EVICT from RAM, KEEP the selection. The user's chosen models stay
    // selected (the rows still show them) and reload on demand — ejecting frees
    // memory, it does not un-choose the model. (Clearing selection here is what
    // turned the rows into "Unknown"/"—" after an eject.)
    const results = await this.unloadAllModels(true);
    let count = (results.textUnloaded ? 1 : 0) + (results.imageUnloaded ? 1 : 0);
    // Eject means ALL, not just text+image: free every remaining resident (sidecars — whisper/tts/embedding),
    // which unloadAllModels does not touch. Their real unload runs; they lazy-reload on next use. Previously
    // these leaked and kept charging the memory budget after the user ejected everything (DEV-B1).
    for (const r of modelResidencyManager.getResidents()) {
      const ejected = await modelResidencyManager.evictByKey(r.key);
      logger.log(`[MODEL-SM] ejectAll → sidecar ${r.type} (${r.key}) evicted=${ejected}`);
      if (ejected) count += 1;
    }
    if (hasRemote) {
      remoteServerManager.clearActiveRemoteModel();
      count += 1;
    }
    logger.log(`[MODEL-SM] ejectAll → done count=${count}`);
    return { count };
  }
  async getResourceUsage(): Promise<ResourceUsage> {
    return _getResourceUsage();
  }
  private getIds() {
    return { loadedTextModelId: this.loadedTextModelId, loadedImageModelId: this.loadedImageModelId };
  }
  private getLists() {
    const s = useAppStore.getState();
    return { downloadedModels: s.downloadedModels, downloadedImageModels: s.downloadedImageModels };
  }
  private getCurrentlyLoadedMemoryGB(): Promise<number> {
    return _getCurrentlyLoadedMemoryGB(this.getIds(), this.getLists());
  }
  async checkMemoryForModel(modelId: string, modelType: ModelType): Promise<MemoryCheckResult> {
    // Same policy + session-override source as the residency gate so pre-check and gate agree.
    return _checkMemoryForModel({ modelId, modelType, ids: this.getIds(), lists: this.getLists(), policy: modelResidencyManager.getLoadPolicy(), sessionOverride: modelResidencyManager.hasSessionOverride(modelId) });
  }
  async checkMemoryForDualModel(textModelId: string | null, imageModelId: string | null): Promise<MemoryCheckResult> {
    return _checkMemoryForDualModel({ textModelId, imageModelId, lists: this.getLists() });
  }
  async clearTextModelCache(): Promise<void> {
    if (llmService.isModelLoaded()) {
      await llmService.clearKVCache(false);
    }
  }
  async syncWithNativeState(): Promise<void> {
    await _syncWithNativeState({
      loadedTextModelId: this.loadedTextModelId,
      loadedImageModelId: this.loadedImageModelId,
      setLoadedTextModelId: id => {
        this.setLoadedText(id);
      },
      setLoadedImageModelId: id => {
        this.setLoadedImage(id);
      },
      setLoadedImageModelThreads: n => {
        this.loadedImageModelThreads = n;
      },
    });
  }
  subscribe(listener: ModelChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notifyListeners(): void {
    const info = this.getActiveModels();
    this.listeners.forEach(listener => listener(info));
  }
}
export const activeModelService = new ActiveModelService();
