import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { chatTemplateOverride } from '@offgrid/models';
import { useAppStore } from '../stores/appStore';
import logger from '../utils/logger';
import { hardwareService } from './hardware';
import { buildModelParams, type ModelLoadParams } from './llmHelpers';
import { unloadableFile } from './llmNativeLog';
import { validateModelFile } from './llmSafetyChecks';
import { modelMemoryBudgetMB } from './memoryBudget';
import { readModelHeader } from './modelHeader';
import { modelResidencyManager } from './modelResidency';
import { loadPhoneFacts } from './ogaiEngine';
import { resolveSpeculative } from './mtpDetection';

/** Check a model file and turn the person's settings into a load. Throws when the file cannot load. Whether it fits
 *  in memory is OGAI-E's to say, when it loads. */
export async function prepareModelLoad(modelPath: string): Promise<ModelLoadParams> {
  logger.log(`[LLM] prepareModelLoad: ${modelPath}`);
  if (!await RNFS.exists(modelPath)) throw new Error(`Model file not found at: ${modelPath}`);
  const validation = await validateModelFile(modelPath);
  // A split model with a part gone is a missing file: a fresh copy brings it back.
  if (validation.missingPart) throw Object.assign(new Error(`Cannot load model: ${validation.reason}`), { code: 'model_part_missing' });
  if (!validation.valid) throw unloadableFile(`Cannot load model: ${validation.reason}`);
  await loadPhoneFacts(); // the automatic batch depends on the chip
  const settings = useAppStore.getState().settings;
  logger.log(`[LLM] User settings: threads=${settings.nThreads}, batch=${settings.nBatch}, ctx=${settings.contextLength}, gpu=${settings.enableGpu}, flashAttn=${settings.flashAttn}, cache=${settings.cacheType}`);
  const speculative = await resolveSpeculative(modelPath, settings.speculativeDecoding, settings.speculativeMode);
  const chatTemplate = chatTemplateOverride((await readModelHeader(modelPath))?.['tokenizer.chat_template']);
  // The loading mode in Settings says how much of the phone models may take.
  const { total } = await hardwareService.getAppMemoryUsage();
  const memoryLimitMb = Math.round(modelMemoryBudgetMB(total / 1024 ** 2, Platform.OS, modelResidencyManager.getLoadPolicy()));
  return buildModelParams(settings, { speculative, chatTemplate, memoryLimitMb });
}
