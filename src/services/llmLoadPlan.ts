import RNFS from 'react-native-fs';
import { chatTemplateOverride } from '@offgrid/models';
import { modelLimitMB } from '@ogai/react-native';
import { useAppStore } from '../stores/appStore';
import logger from '../utils/logger';
import { hardwareService } from './hardware';
import { buildModelParams, type ModelLoadParams } from './llmHelpers';
import { loadCause } from '../utils/modelLoadCause';
import { validateModelFile } from './llmSafetyChecks';
import { readModelHeader } from './modelHeader';
import { modelResidencyManager } from './modelResidency';
import { loadPhoneFacts } from './ogaiEngine';
import { resolveSpeculative } from './mtpDetection';

/** What models may take on this phone: the loading mode in Settings decides. */
export async function chatMemoryLimitMB(): Promise<number> {
  const { total } = await hardwareService.getAppMemoryUsage();
  return Math.round(modelLimitMB(total / 1024 ** 2, modelResidencyManager.getLoadPolicy()));
}

/** Check a model file and turn the person's settings into a load. Throws when the file cannot load. Whether it fits
 *  in memory is OGAI-E's to say, when it loads. */
export async function prepareModelLoad(modelPath: string): Promise<ModelLoadParams> {
  logger.log(`[LLM] prepareModelLoad: ${modelPath}`);
  if (!await RNFS.exists(modelPath)) throw new Error(`Model file not found at: ${modelPath}`);
  const validation = await validateModelFile(modelPath);
  // A split model with a part gone is a missing file: a fresh copy brings it back.
  if (validation.missingPart) throw Object.assign(new Error(`Cannot load model: ${validation.reason}`), { code: 'model_part_missing' });
  if (!validation.valid) throw Object.assign(new Error(`Cannot load model: ${validation.reason}`), { loadFailure: 'unloadable-file', code: loadCause(validation.code) });
  await loadPhoneFacts(); // the automatic batch depends on the chip
  const settings = useAppStore.getState().settings;
  logger.log(`[LLM] User settings: threads=${settings.nThreads}, batch=${settings.nBatch}, ctx=${settings.contextLength}, gpu=${settings.enableGpu}, flashAttn=${settings.flashAttn}, cache=${settings.cacheType}`);
  const speculative = await resolveSpeculative(modelPath, settings.speculativeDecoding, { mode: settings.speculativeMode, max: settings.speculativeDraftMax });
  const chatTemplate = chatTemplateOverride((await readModelHeader(modelPath))?.['tokenizer.chat_template']);
  return buildModelParams(settings, { speculative, chatTemplate, memoryLimitMb: await chatMemoryLimitMB() });
}
