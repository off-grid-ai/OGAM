import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { chatTemplateOverride, stateCacheBudgetMb, LOW_RAM_ANDROID_GB, splitGgufPartNames } from '@offgrid/models';
import { useAppStore } from '../stores/appStore';
import { statFile } from '../utils/fileStat';
import logger from '../utils/logger';
import { hardwareService } from './hardware';
import { buildModelParams, type ModelLoadParams } from './llmHelpers';
import { unloadableFile } from './llmNativeLog';
import { validateModelFile, checkMemoryForModel, resolveSafeContext } from './llmSafetyChecks';
import { startsInLowMemory } from './lowMemoryLoads';
import { effectiveAvailableMB } from './memoryBudget';
import { readModelFileType, readModelHeader } from './modelHeader';
import { modelResidencyManager } from './modelResidency';
import { resolveSpeculative } from './mtpDetection';

/** A model's bytes on disk: every part of a split model, which llama.cpp loads from the first part's path. */
export async function modelBytesOnDisk(modelPath: string): Promise<number> {
  const sizes = await Promise.all(splitGgufPartNames(modelPath).map(async part => (await statFile(part))?.size ?? 0));
  return sizes.reduce((total, size) => total + size, 0);
}

/** What Android frees by closing background apps before it kills the app in front. 7 GB phones
 *  loaded K2 Horizon 3.7B as a copy (about 4.4 GB with its KV cache) with a median 3.0 GB free,
 *  and crashed with 1.9 GB free (0.0.122, in-app analytics). A phone under 6 GB has nothing to spare:
 *  a Galaxy A52s closed every background app and still killed ours 1.2 GB into a copy, with 2.1 GB
 *  free at the start (Test Lab, 26 Dec 2026). */
const copyReclaimBytes = (totalBytes: number): number =>
  totalBytes / 1024 ** 3 < LOW_RAM_ANDROID_GB ? 0 : 1024 ** 3;

export interface ModelLoadPlan {
  fileSize: number;
  projectorFileSize: number;
  memCheck: Awaited<ReturnType<typeof checkMemoryForModel>>;
  params: ModelLoadParams;
}

/** Check a model file and work out how to load it in the memory this phone has. Throws when it should not load. */
export async function prepareModelLoad(modelPath: string, override: boolean = false, reclaimBytes: number = 0, mmProjPath?: string): Promise<ModelLoadPlan> {
  logger.log(`[LLM] prepareModelLoad: ${modelPath}`);
  if (!await RNFS.exists(modelPath)) throw new Error(`Model file not found at: ${modelPath}`);
  const validation = await validateModelFile(modelPath);
  // A split model with a part gone is a missing file: a fresh copy brings it back.
  if (validation.missingPart) throw Object.assign(new Error(`Cannot load model: ${validation.reason}`), { code: 'model_part_missing' });
  if (!validation.valid) throw unloadableFile(`Cannot load model: ${validation.reason}`);
  const settings = useAppStore.getState().settings;
  logger.log(`[LLM] User settings: threads=${settings.nThreads}, batch=${settings.nBatch}, ctx=${settings.contextLength}, gpu=${settings.enableGpu}, flashAttn=${settings.flashAttn}, cache=${settings.cacheType}`);
  const recommendedThreads = await hardwareService.getRecommendedThreadCount();
  // nThreads === 0 is the "auto" sentinel — substitute the hardware-recommended count.
  // Any explicit user choice (1–12) is respected as-is.
  const effectiveNThreads = settings.nThreads === 0 ? recommendedThreads : settings.nThreads;
  const speculative = await resolveSpeculative(modelPath, settings.speculativeDecoding, settings.speculativeMode);
  const fileType = await readModelFileType(modelPath);
  const chatTemplate = chatTemplateOverride((await readModelHeader(modelPath))?.['tokenizer.chat_template']);
  const memory = await hardwareService.getAppMemoryUsage();
  const freeRamMb = memory.available / (1024 * 1024);
  const paramsFor = (lowMemory: boolean) => buildModelParams(
    { ...settings, nThreads: effectiveNThreads },
    { fileType, totalRamGb: memory.total / 1024 ** 3, stateCacheBudgetMb: stateCacheBudgetMb(freeRamMb), speculative, lowMemory, chatTemplate },
  );
  // A model that died loading as a copy before starts mapped (lowMemoryLoads).
  let params = paramsFor(await startsInLowMemory(modelPath));
  logger.log(`[LLM] Resolved params: threads=${params.nThreads}, batch=${params.nBatch}, ctx=${params.ctxLen}, gpuLayers=${params.nGpuLayers}, fileType=${fileType}, copies=${params.copiesWeights}`);
  const fileSize = await modelBytesOnDisk(modelPath);
  // The vision projector loads beside the model (initMultimodal), copied into memory, not mapped.
  const projectorFileSize = mmProjPath && await RNFS.exists(mmProjPath) ? (await statFile(mmProjPath))?.size ?? 0 : 0;
  // A model about to be released for this one gives its memory back.
  const getReleasedMem = async (): Promise<{ available: number; total: number; used: number }> => {
    const raw = await hardwareService.getAppMemoryUsage();
    return { ...raw, available: raw.available + reclaimBytes };
  };
  // A copy also gets what Android frees by closing background apps.
  const getFreeMem = async (): Promise<{ available: number; total: number; used: number }> => {
    const raw = await getReleasedMem();
    return { ...raw, available: raw.available + copyReclaimBytes(raw.total) };
  };
  // Mapped weights may count pages the OS can reclaim (Android: up to the physical budget).
  // Policy comes from the residency manager (the authoritative owner).
  const getMappedMem = async (): Promise<{ available: number; total: number; used: number }> => {
    const raw = await getReleasedMem();
    const availableMB = effectiveAvailableMB(raw.available / (1024 * 1024), raw.total / (1024 * 1024), {
      platform: Platform.OS,
      policy: modelResidencyManager.getLoadPolicy(),
    });
    return { ...raw, available: availableMB * 1024 * 1024 };
  };
  // The GPU wires a loaded model's pages, so the one about to be released gives them back here too
  // (iPhone 17 Pro Max: releasing MiniCPM-V gave 2 GB back, and the switch was refused without it).
  const freePages = Platform.OS === 'ios' ? await hardwareService.getSystemAvailableBytes() : null;
  const systemAvailableBytes = freePages ? freePages + reclaimBytes : null;
  // Copied weights are charged in full against what is free right now: no reclaim credit, since
  // the OS kills the app before it reclaims enough (7 GB Android, 0.0.122). Mapped weights are
  // bounded by the fit rule, and only the KV cache must fit in what is free.
  const check = (p: typeof params) => checkMemoryForModel({
    modelFileSize: fileSize, contextLength: p.ctxLen, getAvailableMemory: p.copiesWeights ? getFreeMem : getMappedMem,
    quantizedCache: !p.usesF16Cache, weightsMapped: !p.copiesWeights, projectorFileSize, systemAvailableBytes,
  });
  let memCheck = await check(params);
  if (!memCheck.safe && params.copiesWeights) {
    // Too big to copy into what is free: load it mapped (slower) instead of refusing or crashing.
    const mapped = paramsFor(true);
    const mappedCheck = await check(mapped);
    if (mappedCheck.safe || override) {
      logger.log(`[LLM] Low-memory mode: a copy needs ${memCheck.requiredMB.toFixed(0)}MB, ${memCheck.availableMB.toFixed(0)}MB free`);
      params = mapped;
      memCheck = mappedCheck;
    }
  }
  if (!memCheck.safe) {
    // Keep the selected context. A failed estimate asks for Load Anyway; an explicit
    // override passes the selected value to native init even when memory is tight.
    const decision = await resolveSafeContext({
      fileSize, requestedCtx: params.ctxLen, quantizedCache: !params.usesF16Cache, weightsMapped: !params.copiesWeights,
      projectorFileSize, override, getAvailableMemory: params.copiesWeights ? getFreeMem : getMappedMem, memCheck,
    });
    memCheck = decision.memCheck;
  }
  logger.log(`[LLM] Memory check: estimatedMB=${memCheck.estimatedMB.toFixed(0)}, availableMB=${memCheck.availableMB.toFixed(0)}, safe=${memCheck.safe}, ctx=${params.ctxLen}`);
  return { fileSize, projectorFileSize, memCheck, params };
}
