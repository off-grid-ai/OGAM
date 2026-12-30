/**
 * Memory check helpers for ActiveModelService.
 * All functions are pure/standalone — they receive state via parameter objects.
 */

import { Platform } from 'react-native';
import { mobileCopiesWeights } from '@offgrid/models';
import { DownloadedModel, ONNXImageModel } from '../../types';
import { readModelFileType, readModelHeader } from '../modelHeader';
import { buildModelParams } from '../llmHelpers';
import { hardwareService } from '../hardware';
import { llmService } from '../llm';
import { liteRTService } from '../litert';
import {
  ModelType,
  MemoryCheckResult,
  MemoryCheckSeverity,
  liteRTIPhoneMemoryMB,
  mlxMemoryMB,
  LITERT_ANDROID_OVERHEAD_MULTIPLIER,
  textOverheadMultiplier,
  IMAGE_MODEL_OVERHEAD_MULTIPLIER,
} from './types';
import { useAppStore } from '../../stores';
import { modelMemoryBudgetMB, modelWarningThresholdMB, LoadPolicy } from '../memoryBudget';

// ---------------------------------------------------------------------------
// Budget helpers
// ---------------------------------------------------------------------------

// The pre-load check reads the SAME budget owner as the residency manager, so it
// must honour the SAME load policy — otherwise aggressive mode would relax the
// residency gate while the pre-check kept blocking/warning at balanced limits.
const getMemoryBudgetGB = async (policy: LoadPolicy = 'balanced'): Promise<number> => {
  const deviceInfo = await hardwareService.getDeviceInfo();
  const totalMB = deviceInfo.totalMemory / (1024 * 1024);
  return modelMemoryBudgetMB(totalMB, undefined, policy) / 1024;
};

const getMemoryWarningThresholdGB = async (): Promise<number> => {
  const deviceInfo = await hardwareService.getDeviceInfo();
  const totalMB = deviceInfo.totalMemory / (1024 * 1024);
  return modelWarningThresholdMB(totalMB) / 1024;
};

// ---------------------------------------------------------------------------
// Size estimators
// ---------------------------------------------------------------------------

/** What a text model takes going by its file size alone: the answer until its header is read, and the only one for LiteRT. */
export function flatTextModelMemoryMB(model: DownloadedModel, inferenceBackend?: string): number {
  if (model.engine === 'mlx') return mlxMemoryMB(model.fileSize);
  if (model.engine === 'litert' && Platform.OS === 'ios') return liteRTIPhoneMemoryMB(model.fileSize);
  const multiplier = model.engine === 'litert' ? LITERT_ANDROID_OVERHEAD_MULTIPLIER : textOverheadMultiplier(inferenceBackend);
  return Math.ceil(hardwareService.estimateModelRam(model, multiplier) / (1024 * 1024));
}

export async function estimateTextModelMemoryMB(model: DownloadedModel): Promise<number> {
  const settings = useAppStore.getState().settings;
  const fallbackMB = flatTextModelMemoryMB(model, settings.inferenceBackend);
  if (model.engine !== 'llama') return fallbackMB;
  try {
    // The header is read once per file and shared (modelHeader). Reading it fresh here for every
    // downloaded model held the JS thread for ~2.5 s each time the text picker opened (hand test 89).
    const metadata = (await readModelHeader(model.filePath)) ?? {};
    const architecture = metadata['general.architecture'];
    if (typeof architecture !== 'string') return fallbackMB;
    const number = (field: string): number | undefined => {
      const value = metadata[`${architecture}.${field}`];
      const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    };
    const blocks = number('block_count');
    const heads = number('attention.head_count');
    const kvHeads = number('attention.head_count_kv') ?? heads;
    const embedding = number('embedding_length');
    const keyLength = number('attention.key_length') ?? (embedding && heads ? embedding / heads : undefined);
    const valueLength = number('attention.value_length') ?? keyLength;
    const vocabulary = number('vocab_size');
    if (!blocks || !kvHeads || !embedding || !keyLength || !valueLength) {
      return fallbackMB;
    }
    const params = buildModelParams(model.filePath, settings);
    const context = Math.min(params.ctxLen, number('attention.sliding_window') ?? params.ctxLen);
    const cacheType = params.usesF16Cache ? 'f16' : settings.cacheType;
    const bytesPerElement = cacheType === 'q4_0' ? 18 / 32
      : cacheType === 'q8_0' ? 34 / 32 : 2;
    const kvBytes = blocks * context * kvHeads * (keyLength + valueLength) * bytesPerElement;
    const computeBytes = ((vocabulary ?? 0) + embedding) * params.nBatch * 4;
    const totalBytes = Math.ceil((model.fileSize + (model.mmProjFileSize ?? 0) + kvBytes + computeBytes) * 1.1);
    return Math.ceil(totalBytes / (1024 * 1024));
  } catch {
    return fallbackMB;
  }
}

/** True for a chat model this phone copies into memory (Android repacks its weights): it runs
 *  fastest as a copy, and loads mapped when the copy will not fit in free RAM. */
export async function textPrefersCopy(model: DownloadedModel): Promise<boolean> {
  if (Platform.OS !== 'android' || model.engine !== 'llama') return false;
  return mobileCopiesWeights('android', await readModelFileType(model.filePath));
}

async function estimateModelMemoryGB(
  model: DownloadedModel | ONNXImageModel,
  type: ModelType,
): Promise<number> {
  if (type === 'text') return (await estimateTextModelMemoryMB(model as DownloadedModel)) / 1024;
  const imageModel = model as ONNXImageModel;
  // The image load gate remains the owner of its existing estimate.
  const estimate = hardwareService.estimateImageModelRam?.(imageModel);
  if (estimate != null) return estimate / (1024 * 1024 * 1024);
  const sizeGB = (imageModel.size || 0) / (1024 * 1024 * 1024);
  return sizeGB * IMAGE_MODEL_OVERHEAD_MULTIPLIER;
}

export interface LoadedModelIds {
  loadedTextModelId: string | null;
  loadedImageModelId: string | null;
}

export interface ModelLists {
  downloadedModels: DownloadedModel[];
  downloadedImageModels: ONNXImageModel[];
}

export async function getCurrentlyLoadedMemoryGB(
  ids: LoadedModelIds,
  lists: ModelLists,
): Promise<number> {
  let totalGB = 0;

  if (ids.loadedTextModelId && (llmService.isModelLoaded() || liteRTService.isModelLoaded())) {
    const textModel = lists.downloadedModels.find(m => m.id === ids.loadedTextModelId);
    if (textModel) {
      totalGB += await estimateModelMemoryGB(textModel, 'text');
    }
  }

  if (ids.loadedImageModelId) {
    const imageModel = lists.downloadedImageModels.find(
      m => m.id === ids.loadedImageModelId,
    );
    if (imageModel) {
      totalGB += await estimateModelMemoryGB(imageModel, 'image');
    }
  }

  return totalGB;
}

/** Memory used by OTHER models already loaded (not the one being replaced). */
async function getOtherLoadedMemoryGB(
  modelType: ModelType,
  ids: LoadedModelIds,
  lists: ModelLists,
): Promise<number> {
  let totalGB = 0;
  if (modelType === 'text' && ids.loadedImageModelId) {
    const imageModel = lists.downloadedImageModels.find(
      m => m.id === ids.loadedImageModelId,
    );
    if (imageModel) {
      totalGB += await estimateModelMemoryGB(imageModel, 'image');
    }
  }
  if (modelType === 'image' && ids.loadedTextModelId && (llmService.isModelLoaded() || liteRTService.isModelLoaded())) {
    const textModel = lists.downloadedModels.find(m => m.id === ids.loadedTextModelId);
    if (textModel) {
      totalGB += await estimateModelMemoryGB(textModel, 'text');
    }
  }
  return totalGB;
}

// ---------------------------------------------------------------------------
// checkMemoryForModel
// ---------------------------------------------------------------------------

export interface CheckMemoryParams {
  modelId: string;
  modelType: ModelType;
  ids: LoadedModelIds;
  lists: ModelLists;
  /** Active load policy. Defaults to balanced so existing callers are unchanged. */
  policy?: LoadPolicy;
  /** User already approved a memory override for this model this session → don't re-prompt. */
  sessionOverride?: boolean;
}

export async function checkMemoryForModel(
  params: CheckMemoryParams,
): Promise<MemoryCheckResult> {
  const { modelId, modelType, ids, lists, policy, sessionOverride } = params;
  const memoryBudgetGB = await getMemoryBudgetGB(policy);
  const warningThresholdGB = await getMemoryWarningThresholdGB();

  const model =
    modelType === 'text'
      ? lists.downloadedModels.find(m => m.id === modelId)
      : lists.downloadedImageModels.find(m => m.id === modelId);

  if (!model) {
    return {
      canLoad: false,
      severity: 'blocked',
      availableMemoryGB: 0,
      requiredMemoryGB: 0,
      currentlyLoadedMemoryGB: 0,
      totalRequiredMemoryGB: 0,
      remainingAfterLoadGB: 0,
      message: 'Model not found',
    };
  }

  const requiredMemoryGB = await estimateModelMemoryGB(model, modelType);
  const currentlyLoadedMemoryGB = await getOtherLoadedMemoryGB(modelType, ids, lists);
  const totalRequiredMemoryGB = requiredMemoryGB + currentlyLoadedMemoryGB;
  const remainingBudgetGB = memoryBudgetGB - totalRequiredMemoryGB;

  const modelName = 'name' in model ? model.name : modelId;

  // Already approved for this model this session → skip the gate so the user isn't
  // re-prompted every time it's evicted and reloaded (text↔image↔TTS swaps).
  if (sessionOverride) {
    return {
      canLoad: true, severity: 'safe',
      availableMemoryGB: memoryBudgetGB - currentlyLoadedMemoryGB,
      requiredMemoryGB, currentlyLoadedMemoryGB, totalRequiredMemoryGB,
      remainingAfterLoadGB: remainingBudgetGB,
      message: `${modelName} — load override approved for this session.`,
    };
  }
  const requiredStr = requiredMemoryGB.toFixed(1);
  const totalStr = totalRequiredMemoryGB.toFixed(1);
  const budgetStr = memoryBudgetGB.toFixed(1);

  let severity: MemoryCheckSeverity;
  let canLoad: boolean;
  let message: string;

  if (totalRequiredMemoryGB > memoryBudgetGB) {
    severity = 'critical';
    canLoad = false;
    message =
      currentlyLoadedMemoryGB > 0
        ? `Cannot load ${modelName} (~${requiredStr} GB) while other models are loaded. ` +
          `Total would be ~${totalStr} GB, exceeding your device's ~${budgetStr} GB safe limit. ` +
          `Unload the other model first, or choose a smaller model.`
        : `${modelName} requires ~${requiredStr} GB which exceeds your device's ~${budgetStr} GB safe limit. ` +
          `This model is too large for your device. Choose a smaller model.`;
  } else if (totalRequiredMemoryGB > warningThresholdGB) {
    severity = 'warning';
    canLoad = true;
    message =
      `Loading ${modelName} will use ~${requiredStr} GB. ` +
      `Total model memory will be ~${totalStr} GB, near your device's safe limit. ` +
      `The app may become slow. Continue anyway?`;
  } else {
    severity = 'safe';
    canLoad = true;
    message = `${modelName} requires ~${requiredStr} GB. Safe to load.`;
  }

  return {
    canLoad,
    severity,
    availableMemoryGB: memoryBudgetGB - currentlyLoadedMemoryGB,
    requiredMemoryGB,
    currentlyLoadedMemoryGB,
    totalRequiredMemoryGB,
    remainingAfterLoadGB: remainingBudgetGB,
    message,
  };
}

// ---------------------------------------------------------------------------
// checkMemoryForDualModel
// ---------------------------------------------------------------------------

export interface CheckDualMemoryParams {
  textModelId: string | null;
  imageModelId: string | null;
  lists: ModelLists;
}

export async function checkMemoryForDualModel(
  params: CheckDualMemoryParams,
): Promise<MemoryCheckResult> {
  const { textModelId, imageModelId, lists } = params;
  const memoryBudgetGB = await getMemoryBudgetGB();
  const warningThresholdGB = await getMemoryWarningThresholdGB();

  let totalRequiredGB = 0;
  const modelNames: string[] = [];

  if (textModelId) {
    const textModel = lists.downloadedModels.find(m => m.id === textModelId);
    if (textModel) {
      totalRequiredGB += await estimateModelMemoryGB(textModel, 'text');
      modelNames.push(textModel.name);
    }
  }

  if (imageModelId) {
    const imageModel = lists.downloadedImageModels.find(m => m.id === imageModelId);
    if (imageModel) {
      totalRequiredGB += await estimateModelMemoryGB(imageModel, 'image');
      modelNames.push(imageModel.name);
    }
  }

  const remainingBudgetGB = memoryBudgetGB - totalRequiredGB;
  const namesStr = modelNames.join(' + ');
  const requiredStr = totalRequiredGB.toFixed(1);
  const budgetStr = memoryBudgetGB.toFixed(1);

  let severity: MemoryCheckSeverity;
  let canLoad: boolean;
  let message: string;

  if (totalRequiredGB > memoryBudgetGB) {
    severity = 'critical';
    canLoad = false;
    message =
      `Cannot load both models. ` +
      `${namesStr} would require ~${requiredStr} GB, exceeding your device's ~${budgetStr} GB safe limit.`;
  } else if (totalRequiredGB > warningThresholdGB) {
    severity = 'warning';
    canLoad = true;
    message =
      `Loading ${namesStr} will use ~${requiredStr} GB, near your device's safe limit. ` +
      `Performance may be affected.`;
  } else {
    severity = 'safe';
    canLoad = true;
    message = `${namesStr} will use ~${requiredStr} GB. Safe to load.`;
  }

  return {
    canLoad,
    severity,
    availableMemoryGB: memoryBudgetGB,
    requiredMemoryGB: totalRequiredGB,
    currentlyLoadedMemoryGB: 0,
    totalRequiredMemoryGB: totalRequiredGB,
    remainingAfterLoadGB: remainingBudgetGB,
    message,
  };
}
