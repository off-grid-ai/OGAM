/**
 * Reranking: score texts against a question with a reranker model (bge-reranker, Qwen3-Reranker) on
 * llama.cpp. The app has no reranker of its own, so it uses one the person imported in Models.
 */
import { load, OgaiError, run, unload as unloadModel } from '@ogai/react-native';
import { useAppStore } from '../stores';
import type { DownloadedModel } from '../types';
import logger from '../utils/logger';
import { isRerankerModel } from '../utils/modelSelectorFilters';
import { modelResidencyManager } from './modelResidency';
import { readModelHeader } from './modelHeader';
import { modelMaxContextFromMetadata } from './llmHelpers';

const RESIDENT_KEY = 'rerank';
/** A question and one text, in tokens. Longer pairs are refused by the engine. */
const MAX_CONTEXT = 2048;

/** The file of the reranker in memory. */
let loaded: string | null = null;

/** A question and text longer than the model can read together: the caller's to fix, not a failure. */
export class RerankTooLongError extends Error {}

/** The reranker on this phone, by its name: no other model scores a pair of texts. */
export function installedReranker(): DownloadedModel | undefined {
  return useAppStore.getState().downloadedModels.find(isRerankerModel);
}

export const rerankerLoaded = (): boolean => loaded !== null;

async function unload(): Promise<void> {
  loaded = null;
  modelResidencyManager.release(RESIDENT_KEY);
  await unloadModel('rerank').catch(error => logger.warn('[Rerank] release failed', error));
}

async function ensureLoaded(model: DownloadedModel): Promise<void> {
  if (loaded === model.filePath) return;
  if (loaded) await unload();
  const trained = modelMaxContextFromMetadata((await readModelHeader(model.filePath)) ?? undefined);
  await modelResidencyManager.runExclusive('load:rerank', async () => {
    const spec = { key: RESIDENT_KEY, type: 'embedding' as const, sizeMB: Math.ceil(model.fileSize / (1024 * 1024)) + 128 };
    if (!(await modelResidencyManager.makeRoomFor(spec)).fits) throw new Error('Not enough free memory for the reranking model.');
    await load({ type: 'rerank', model: model.filePath, devices: ['cpu'], load: { context: Math.min(MAX_CONTEXT, trained ?? 512), map_weights: true } });
    loaded = model.filePath;
    modelResidencyManager.register(spec, unload);
  });
}

/** Every text's score against the question, best first. */
export async function rerank(model: DownloadedModel, query: string, documents: string[]): Promise<{ index: number; score: number }[]> {
  await ensureLoaded(model);
  try {
    const { results } = await run({ type: 'rerank', model: model.filePath, input: { query, documents } });
    return results.map(({ index, relevance_score }) => ({ index, score: relevance_score }));
  } catch (error) {
    if (error instanceof OgaiError && error.status === 413) throw new RerankTooLongError(error.message.replace('this model', model.name));
    throw error;
  }
}
