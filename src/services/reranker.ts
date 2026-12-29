/**
 * Reranking: score texts against a question with a reranker model (bge-reranker, Qwen3-Reranker) on
 * llama.cpp. The app has no reranker of its own, so it uses one the person imported in Models.
 */
import { initLlama, type LlamaContext } from 'llama.rn';
import { useAppStore } from '../stores';
import type { DownloadedModel } from '../types';
import logger from '../utils/logger';
import { isRerankerModel } from '../utils/modelSelectorFilters';
import { modelResidencyManager } from './modelResidency';
import { readModelHeader } from './modelHeader';
import { loadDevices } from './llmDeviceLimits';
import { besideReplies } from './replySteps';

const RESIDENT_KEY = 'rerank';
/** A question and one text, in tokens. Longer pairs are refused by the engine. */
const MAX_CONTEXT = 2048;

/** What the engine scores a text it could not read. */
const NO_SCORE = -1e6;

type Loaded = { path: string; context: LlamaContext; size: number };
let loaded: Loaded | null = null;

/** A question and text longer than the model can read together: the caller's to fix, not a failure. */
export class RerankTooLongError extends Error {}

/** The reranker on this phone, by its name: no other model scores a pair of texts. */
export function installedReranker(): DownloadedModel | undefined {
  return useAppStore.getState().downloadedModels.find(isRerankerModel);
}

export const rerankerLoaded = (): boolean => loaded !== null;

async function unload(): Promise<void> {
  const context = loaded?.context;
  loaded = null;
  modelResidencyManager.release(RESIDENT_KEY);
  await context?.release().catch(error => logger.warn('[Rerank] release failed', error));
}

async function contextFor(model: DownloadedModel): Promise<Loaded> {
  if (loaded?.path === model.filePath) return loaded;
  if (loaded) await unload();
  const header = await readModelHeader(model.filePath);
  const trained = Number(header?.[`${String(header?.['general.architecture'])}.context_length`]);
  const size = Math.min(MAX_CONTEXT, trained > 0 ? trained : 512);
  return modelResidencyManager.runExclusive('load:rerank', async () => {
    const spec = { key: RESIDENT_KEY, type: 'embedding' as const, sizeMB: Math.ceil(model.fileSize / (1024 * 1024)) + 128 };
    if (!(await modelResidencyManager.makeRoomFor(spec)).fits) throw new Error('Not enough free memory for the reranking model.');
    const context = await initLlama({
      model: model.filePath, embedding: true, pooling_type: 'rank', n_gpu_layers: 0, ...loadDevices(0),
      n_ctx: size, n_batch: size, n_ubatch: size, use_mlock: false, use_mmap: true,
    });
    // The engine's one-off rerank() samples a next word that a reranker does not have, and aborts the app
    // (llama.rn b13705.6 and before). Its parallel route reads the score and nothing else.
    await context.parallel.enable({ n_parallel: 1, n_batch: size });
    loaded = { path: model.filePath, context, size };
    modelResidencyManager.register(spec, unload);
    return loaded;
  });
}

/** Every text's score against the question, best first. */
export async function rerank(model: DownloadedModel, query: string, documents: string[]): Promise<{ index: number; score: number }[]> {
  const { context, size } = await contextFor(model);
  return besideReplies(async () => {
    const lengthOf = async (text: string): Promise<number> => (await context.tokenize(text)).tokens.length;
    const room = size - (await lengthOf(query)) - 8; // the marks the engine puts around the pair
    for (const [index, document] of documents.entries()) {
      if (await lengthOf(document) > room) throw new RerankTooLongError(`Text ${index + 1} is too long for ${model.name}. Split it and send the parts.`);
    }
    const { promise } = await context.parallel.rerank(query, documents);
    const results = await promise;
    if (results.some(({ score }) => score <= NO_SCORE)) throw new Error('The reranking model could not read the texts.');
    return results.map(({ index, score }) => ({ index, score }));
  });
}
