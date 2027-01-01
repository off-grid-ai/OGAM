/** What a chat model takes in memory. OGAI-E does the sums; the app hands it the file, its header and the settings. */
import { chatMemoryMB, chatRefusal, copiesWeights } from '@ogai/react-native';
import { useAppStore } from '../../stores';
import type { DownloadedModel } from '../../types';
import { buildModelParams, chipOf } from '../llmHelpers';
import { chatMemoryLimitMB } from '../llmLoadPlan';
import { readModelHeader } from '../modelHeader';

/** What a chat model takes going by its file alone: the answer until its header is read. */
export function flatTextModelMemoryMB(model: DownloadedModel, header?: Record<string, unknown> | null): number {
  const { settings } = useAppStore.getState();
  const params = buildModelParams(settings);
  return chatMemoryMB({
    engine: model.engine,
    bytes: model.fileSize,
    projectorBytes: (model.engine === 'llama' ? model.mmProjFileSize : undefined) ?? 0,
    context: params.ctxLen,
    batch: params.nBatch,
    kvCache: params.usesF16Cache ? 'f16' : settings.cacheType,
    chip: chipOf(settings.inferenceBackend),
    header,
  });
}

/** The header is read once per file and shared (modelHeader): reading it fresh here for every downloaded model held
 *  the JS thread for ~2.5 s each time the text picker opened (hand test 89). */
export async function estimateTextModelMemoryMB(model: DownloadedModel): Promise<number> {
  return flatTextModelMemoryMB(model, model.engine === 'llama' ? await readModelHeader(model.filePath) : null);
}

/** Why a llama.cpp model would not load once `backMB` more is free, in OGAI-E's words, or undefined when it would. */
export async function textRefusal(model: DownloadedModel, backMB: number): Promise<string | undefined> {
  const params = buildModelParams(useAppStore.getState().settings);
  return chatRefusal({
    path: model.filePath,
    projectorPath: model.engine === 'llama' ? model.mmProjPath : undefined,
    context: params.ctxLen,
    kvCache: params.usesF16Cache ? 'f16' : 'q8_0',
    limitMB: await chatMemoryLimitMB(),
  }, backMB);
}

/** True for a chat model this phone copies into memory (Android repacks its weights): it runs
 *  fastest as a copy, and loads mapped when the copy will not fit in free RAM. */
export async function textPrefersCopy(model: DownloadedModel): Promise<boolean> {
  return model.engine === 'llama' && copiesWeights(model.filePath);
}
