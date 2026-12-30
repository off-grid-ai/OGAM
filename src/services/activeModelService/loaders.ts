/**
 * Low-level load/unload helpers for ActiveModelService.
 * Extracted to keep index.ts under the max-lines limit.
 */

import { Platform, ToastAndroid } from 'react-native';
import { useAppStore } from '../../stores';
import { DownloadedModel, LlamaDownloadedModel, ONNXImageModel, INFERENCE_BACKENDS, isLiteRTModel } from '../../types';
import { llmService } from '../llm';
import { liteRTService } from '../litert';
import { getCuratedLiteRTContextLimit } from '../curatedLiteRTRegistry';
import { unloadAllTextEngines, unloadOtherTextEngines } from '../engines';
import { localDreamGeneratorService as onnxImageGeneratorService } from '../localDreamGenerator';
import { modelManager } from '../modelManager';
import { recordModelCardReasoning } from '../modelCardReasoning';
import { hardwareService } from '../hardware';
import { modelResidencyManager } from '../modelResidency';
import { imageModelExceedsPhone, imageModelNeedLabel, imageModelNeedMB, imageModelReserveMB } from '../imageModelMemory';
import logger from '../../utils/logger';
import RNFS from 'react-native-fs';
import {
  canKeepMmProjLink,
  isMMProjFile,
  pickMmProjForModel,
} from '../mmproj';
import { sizeToBytes } from '../../utils/fileSize';

async function scanDirForMmProj(modelFilePath: string): Promise<RNFS.ReadDirResItemT | undefined> {
  const modelDir = modelFilePath.substring(0, modelFilePath.lastIndexOf('/'));
  const modelName = modelFilePath.substring(modelFilePath.lastIndexOf('/') + 1);
  const files = await RNFS.readDir(modelDir);
  const mmProjFiles = files.filter((f: { name: string; isFile: () => boolean }) => f.isFile() && isMMProjFile(f.name));
  const chosen = pickMmProjForModel(modelName, mmProjFiles.map(f => f.name));
  return mmProjFiles.find(f => f.name === chosen);
}

async function resolveMmProjPath(
  model: LlamaDownloadedModel,
  modelId: string,
): Promise<string | undefined> {
  // Fast path: a persisted mmProjPath that still exists AND actually belongs to this model. The old
  // first-match scan could persist a MISMATCHED projector (E2B model → E4B mmproj); without the belongs-to
  // check the fast path would keep returning that stale wrong path forever, so the vision fix never lands on
  // an already-broken install. Validate the stem and re-scan (self-heal) when it doesn't match.
  if (model.mmProjPath && (await RNFS.exists(model.mmProjPath))) {
    const persistedName = model.mmProjPath.substring(model.mmProjPath.lastIndexOf('/') + 1);
    const modelName = model.filePath.substring(model.filePath.lastIndexOf('/') + 1);
    if (canKeepMmProjLink(modelName, persistedName)) {
      return model.mmProjPath;
    }
    logger.warn(`[LLM] persisted mmproj "${persistedName}" does not belong to model "${modelName}" — rescanning`);
  }

  try {
    const mmProjFile = await scanDirForMmProj(model.filePath);
    if (!mmProjFile) {
      return undefined;
    }

    const { downloadedModels, setDownloadedModels } = useAppStore.getState();
    const updatedModels = downloadedModels.map(m => {
      if (m.id !== modelId) {
        return m;
      }
      return {
        ...m,
        mmProjPath: mmProjFile.path,
        mmProjFileName: mmProjFile.name,
        mmProjFileSize: sizeToBytes(mmProjFile.size),
        isVisionModel: true,
      };
    });
    setDownloadedModels(updatedModels);
    await modelManager.saveModelWithMmproj(modelId, mmProjFile.path);
    return mmProjFile.path;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Text model loader
// ---------------------------------------------------------------------------

/** The selection writer for a load: the context's own, else the store's. */
function recordSelection(ctx: TextLoadContext): (modelId: string | null) => void {
  return ctx.recordSelection ?? ctx.store.setActiveModelId;
}

export interface TextLoadContext {
  model: DownloadedModel;
  modelId: string;
  store: ReturnType<typeof useAppStore.getState>;
  timeoutMs: number;
  loadedTextModelId: string | null;
  /** User forced this load ("Load Anyway"/continue) — skip the conservative native
   *  memory gate so the loader's own fallbacks try instead of a hard block. */
  override?: boolean;
  /** Records the chat selection. A utility load (the intent classifier) passes a no-op: borrowing the
   *  text engine for a side task must never make that model the person's chat model. */
  recordSelection?: (modelId: string | null) => void;
  onLoaded: (modelId: string) => void;
  onError: () => void;
  onFinally: () => void;
}

async function doLoadLiteRTModel(ctx: TextLoadContext): Promise<void> {
  if (!isLiteRTModel(ctx.model)) {
    throw new Error('doLoadLiteRTModel called with non-LiteRT model');
  }
  const liteRTModel = ctx.model;
  try {
    if (ctx.loadedTextModelId && ctx.loadedTextModelId !== ctx.modelId) {
      await unloadAllTextEngines(); // cross-engine switch → no co-residence (engine set owned by engines.ts)
      ctx.onError();
    }

    const preferredBackend = ctx.store.settings.liteRTBackend;

    // A curated build's own limit wins over a larger setting: native would clamp silently (the
    // Tensor TPU build's KV cache is fixed at 4096) while JS kept the larger budget for compaction.
    const maxTokens = Math.min(ctx.store.settings.liteRTMaxTokens ?? 4096, getCuratedLiteRTContextLimit(liteRTModel) ?? liteRTModel.maxContextTokens ?? Infinity);
    const contextScalar = Math.max(1, maxTokens / 4096);
    const baseTimeoutMs = 90_000;
    const timeoutMs = Math.min(Math.ceil(baseTimeoutMs * contextScalar), 180_000);

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error(`LiteRT model load timed out after ${timeoutMs / 1000}s.`)),
        timeoutMs,
      );
    });

    try {
      await Promise.race([
        liteRTService.loadModel(ctx.model.filePath, preferredBackend, { supportsVision: liteRTModel.liteRTVision ?? false, supportsAudio: liteRTModel.liteRTAudio ?? false, maxNumTokens: maxTokens }),
        timeoutPromise,
      ]);
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }

    const actualBackend = liteRTService.getActiveBackend();
    if (actualBackend !== preferredBackend) {
      if (preferredBackend === 'gpu' && actualBackend === 'cpu' && maxTokens > 8192 && Platform.OS === 'android') {
        ToastAndroid.showWithGravity(
          `GPU unavailable at ${maxTokens.toLocaleString()} token context. Running on CPU — reduce context length to use GPU.`,
          ToastAndroid.LONG,
          ToastAndroid.BOTTOM,
        );
      }
    }

    // Primes the shader cache so the first real prompt runs at full speed; warmup() itself skips the Pixel 11's NPU.
    if (actualBackend === 'gpu' || actualBackend === 'npu') {
      await liteRTService.warmup();
    }

    // Snapshot the settings that require a full engine reload so the pending-settings
    // banner appears if the user changes them while the model is loaded.
    // Snapshot the RAW setting the banner compares against, NOT the normalized `maxTokens`
    // (`settings.liteRTMaxTokens ?? 4096`): the banner checks `settings.liteRTMaxTokens
    // !== loadedSettings.liteRTMaxTokens`, so if the setting is undefined here we'd store
    // 4096 and it would never equal undefined — a false mismatch that pops the banner the
    // instant a LiteRT model loads, with nothing actually changed.
    ctx.store.setLoadedSettings({
      liteRTBackend: ctx.store.settings.liteRTBackend,
      liteRTMaxTokens: ctx.store.settings.liteRTMaxTokens,
      // Fields not used by LiteRT — set to current values so llama checks don't misfire
      contextLength: ctx.store.settings.contextLength,
      enableGpu: ctx.store.settings.enableGpu,
      gpuLayers: ctx.store.settings.gpuLayers,
      nThreads: ctx.store.settings.nThreads,
      nBatch: ctx.store.settings.nBatch,
      flashAttn: ctx.store.settings.flashAttn,
      speculativeDecoding: ctx.store.settings.speculativeDecoding,
      speculativeMode: ctx.store.settings.speculativeMode,
      speculativeDraftMax: ctx.store.settings.speculativeDraftMax,
      cacheType: ctx.store.settings.cacheType,
    });

    ctx.onLoaded(ctx.modelId);
    recordSelection(ctx)(ctx.modelId);
  } catch (error) {
    ctx.onError();
    recordSelection(ctx)(null); // load FAILED → no active model, consistently (never a stale selection)
    throw error;
  } finally {
    ctx.onFinally();
  }
}

export async function doLoadTextModel(ctx: TextLoadContext): Promise<void> {
  // Route LiteRT models to the LiteRT loader — existing llama path is untouched below
  if (isLiteRTModel(ctx.model)) {
    return doLoadLiteRTModel(ctx);
  }

  try {
    if (ctx.loadedTextModelId && ctx.loadedTextModelId !== ctx.modelId) {
      // Another engine's model (LiteRT) goes now; a llama model stays until llama has checked the
      // new one fits, so a refused switch leaves the chat on the model it had.
      await unloadOtherTextEngines(llmService);
    }

    const mmProjPath = await resolveMmProjPath(ctx.model, ctx.modelId);
    // A model from before heads came with the download, or whose head download failed, gets it now;
    // this load runs without MTP and the next one drafts with it. Imported here, not at the top:
    // loading a model must not pull in the download code (see mtpHeads).
    import('../mtpHeadDownload').then(({ ensureMtpHead }) => ensureMtpHead(ctx.model)).catch(() => {});

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () =>
          reject(
            new Error(
              `Text model loading timed out after ${ctx.timeoutMs / 1000}s. ` +
                'Try a smaller model or reduce context length in settings.',
            ),
          ),
        ctx.timeoutMs,
      );
    });

    try {
      await Promise.race([
        llmService.loadModel(ctx.model.filePath, mmProjPath, { override: ctx.override }),
        timeoutPromise,
      ]);
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
    const multimodalSupport = llmService.getMultimodalSupport();
    // The template can offer a thinking switch the model never uses; its model card says so.
    if (llmService.supportsThinking()) recordModelCardReasoning(ctx.model).catch(() => undefined);

    // Init can fail from incompatibility or temporary memory pressure. Clear only
    // the link and size, keeping vision metadata so repair remains available.
    // Include links just persisted by the directory scan. The file stays on disk
    // so repair or HomeScreen can relink it for a later load attempt.
    if ((mmProjPath || ctx.model.mmProjPath) && !multimodalSupport?.vision && !multimodalSupport?.audio) {
      await modelManager.clearMmProjLink(ctx.modelId);
    }

    // Capture settings that require model reload
    const { settings } = ctx.store;
    const reloadSettings = {
      enableGpu: settings.enableGpu,
      inferenceBackend: settings.inferenceBackend,
      gpuLayers: settings.gpuLayers,
      nThreads: settings.nThreads,
      nBatch: settings.nBatch,
      contextLength: settings.contextLength,
      flashAttn: settings.flashAttn,
      speculativeDecoding: settings.speculativeDecoding,
      speculativeMode: settings.speculativeMode,
      speculativeDraftMax: settings.speculativeDraftMax,
      // Store the effective cache type (f16 may be forced for OpenCL) so the
      // banner doesn't show a false mismatch when the user setting differs.
      cacheType: settings.inferenceBackend === INFERENCE_BACKENDS.OPENCL ? 'f16' : settings.cacheType,
    };
    ctx.store.setLoadedSettings(reloadSettings);

    ctx.onLoaded(ctx.modelId);
    recordSelection(ctx)(ctx.modelId);
  } catch (error) {
    // A refused switch can leave the previous llama model loaded: it stays the active model.
    const previous = ctx.store.downloadedModels.find(m => m.id === ctx.loadedTextModelId);
    if (previous && !isLiteRTModel(previous) && llmService.isModelLoaded() && llmService.getLoadedModelPath() === previous.filePath) {
      recordSelection(ctx)(previous.id);
      throw error;
    }
    ctx.onError();
    recordSelection(ctx)(null); // load FAILED → no active model, consistently (never a stale selection)
    throw error;
  } finally {
    ctx.onFinally();
  }
}

// ---------------------------------------------------------------------------
// Image model loader
// ---------------------------------------------------------------------------

export interface ImageLoadContext {
  model: ONNXImageModel;
  modelId: string;
  imageThreads: number;
  needsThreadReload: boolean;
  cpuOnly: boolean;
  /** iOS Core ML: prefer the GPU over the Neural Engine (chosen by RAM tier). */
  preferGpu: boolean;
  store: ReturnType<typeof useAppStore.getState>;
  timeoutMs: number;
  loadedImageModelId: string | null;
  onLoaded: (modelId: string, threads: number) => void;
  onError: () => void;
  onFinally: () => void;
}

export async function doLoadImageModel(ctx: ImageLoadContext): Promise<void> {
  try {
    if (
      ctx.loadedImageModelId &&
      (ctx.loadedImageModelId !== ctx.modelId || ctx.needsThreadReload)
    ) {
      if (!(await onnxImageGeneratorService.unloadModel())) {
        // The model in use is still in memory: keep it as the loaded one and do not load a second
        // image model on top of it. The caller surfaces this, and a retry can switch again.
        throw Object.assign(
          new Error('The image model in use could not be unloaded, so the other one was not loaded. Try again.'),
          { keepLoaded: true },
        );
      }
      ctx.onError(); // resets loadedImageModelId/threads to null
    }

    let imgTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let loadTimedOut = false;
    const timeoutPromise = new Promise<never>((_, reject) => {
      imgTimeoutId = setTimeout(
        () => {
          loadTimedOut = true;
          reject(new Error('Image model loading timed out'));
        },
        ctx.timeoutMs,
      );
    });
    const nativeLoad = onnxImageGeneratorService.loadModel(
      ctx.model.modelPath,
      ctx.imageThreads,
      {
        backend: ctx.model.backend === 'sd' ? 'sd' : 'auto',
        modelId: ctx.model.id,
        cpuOnly: ctx.cpuOnly,
        attentionVariant: ctx.model.attentionVariant,
        preferGpu: ctx.preferGpu,
      },
    );
    try {
      await Promise.race([nativeLoad, timeoutPromise]);
    } catch (error) {
      if (loadTimedOut && ctx.model.backend === 'sd') {
        // A JS timeout cannot stop native model allocation. Retain the residency
        // lock until it settles, then remove any late context before admitting
        // another modality. Otherwise that context is resident but unregistered.
        logger.warn('[Image] SD load timed out; waiting for native cleanup');
        await nativeLoad.catch(() => {});
        if (!(await onnxImageGeneratorService.unloadModel())) {
          // Cleanup failure is not proof that native memory was released. Keep
          // the existing residency registration/eviction path responsible for it.
          ctx.onLoaded(ctx.modelId, ctx.imageThreads);
          throw new Error('The timed-out image model could not be unloaded.');
        }
        modelResidencyManager.release('image');
      }
      throw error;
    } finally {
      if (imgTimeoutId !== null) clearTimeout(imgTimeoutId);
    }

    ctx.onLoaded(ctx.modelId, ctx.imageThreads);
    ctx.store.setActiveImageModelId(ctx.modelId);
  } catch (error) {
    if (!(error as { keepLoaded?: boolean })?.keepLoaded) ctx.onError();
    throw error;
  } finally {
    ctx.onFinally();
  }
}

/**
 * Gate an image-model load: hardware-capability check (NPU) + residency memory fit
 * (evicting others to make room). Returns whether the load may proceed, and — on a
 * refusal — whether it is overridable ("Load Anyway"). Extracted from ActiveModelService
 * to keep index.ts under the max-lines limit; behavior is unchanged.
 */
export async function checkImageModelCanLoad(
  modelId: string,
  model: ONNXImageModel,
  opts?: { override?: boolean },
): Promise<{ canLoad: boolean; error?: string; overridable?: boolean; tooBig?: boolean }> {
  if (model.backend === 'qnn') {
    const socInfo = await hardwareService.getSoCInfo();
    if (!socInfo.hasNPU) {
      return {
        canLoad: false,
        // A missing NPU is a hardware capability gap, not a memory budget — not overridable.
        error: socInfo.vendor === 'qualcomm'
          ? 'Requires newer Snapdragon'
          : 'NPU models require a Qualcomm Snapdragon processor. Your device does not have a compatible NPU. Please use a GPU model instead.',
      };
    }
  }
  // Before anything is evicted: a model this phone can never hold is refused for good, so the card
  // offers no "Free memory & retry" or "Run anyway" that could only fail or get the app killed.
  if (imageModelExceedsPhone(model)) {
    return {
      canLoad: false,
      tooBig: true,
      error: `${model.name} needs about ${imageModelNeedLabel(model)} of memory, more than this phone can give it. ` +
        'Chat and everything else still work.',
    };
  }
  // Residency manager is authoritative for memory: evict others to fit the budget
  // before loading. If it can't fit even after eviction, block — unless "Load Anyway".
  const { fits } = await modelResidencyManager.makeRoomFor(
    {
      key: 'image',
      type: 'image',
      modelId: model.id,
      sizeMB: imageModelNeedMB(model),
      reserveMB: imageModelReserveMB(model),
      // CoreML/ONNX image weights are dirty (jetsam-counted) memory → gate on real free RAM.
      dirtyMemory: true,
    },
    { override: opts?.override },
  );
  if (!fits) {
    // Refusal UNDER override = survival floor (hard limit) → non-overridable, so the
    // UI stops re-offering "Load Anyway" as a no-op that re-runs the same failing load.
    const overridable = !opts?.override;
    return { canLoad: false, overridable, error: overridable
      ? `Not enough memory to load ${model.name}. Free up space or choose a smaller model.`
      : `Not enough memory to load ${model.name}, even after freeing other models. Close other apps or choose a smaller model.` };
  }
  return { canLoad: true };
}
