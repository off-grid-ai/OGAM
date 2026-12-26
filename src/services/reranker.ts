/**
 * Reranking: score texts against a question with a reranker model (bge-reranker, Qwen3-Reranker) on
 * llama.cpp. The app has no reranker of its own, so it uses one the person imported in Models.
 */
import { initLlama, type LlamaContext } from 'llama.rn';
import { useAppStore } from '../stores';
import type { DownloadedModel } from '../types';
import logger from '../utils/logger';
import { modelResidencyManager } from './modelResidency';
import { readModelHeader } from './modelHeader';
import { besideReplies } from './replySteps';

const RESIDENT_KEY = 'rerank';
/** A question and one text, in tokens. Longer pairs are refused by the engine. */
const MAX_CONTEXT = 2048;

let loaded: { path: string; context: LlamaContext } | null = null;

/** The reranker on this phone, by its name: no other model scores a pair of texts. */
export function installedReranker(): DownloadedModel | undefined {
  return useAppStore.getState().downloadedModels.find(model => /rerank/i.test(`${model.id} ${model.name} ${model.filePath}`));
}

export const rerankerLoaded = (): boolean => loaded !== null;

async function unload(): Promise<void> {
  const context = loaded?.context;
  loaded = null;
  modelResidencyManager.release(RESIDENT_KEY);
  await context?.release().catch(error => logger.warn('[Rerank] release failed', error));
}

async function contextFor(model: DownloadedModel): Promise<LlamaContext> {
  if (loaded?.path === model.filePath) return loaded.context;
  if (loaded) await unload();
  const header = await readModelHeader(model.filePath);
  const trained = Number(header?.[`${String(header?.['general.architecture'])}.context_length`]);
  const size = Math.min(MAX_CONTEXT, trained > 0 ? trained : 512);
  return modelResidencyManager.runExclusive('load:rerank', async () => {
    const spec = { key: RESIDENT_KEY, type: 'embedding' as const, sizeMB: Math.ceil(model.fileSize / (1024 * 1024)) + 128 };
    if (!(await modelResidencyManager.makeRoomFor(spec)).fits) throw new Error('Not enough free memory for the reranking model.');
    const context = await initLlama({
      model: model.filePath, embedding: true, pooling_type: 'rank', n_gpu_layers: 0,
      n_ctx: size, n_batch: size, n_ubatch: size, use_mlock: false, use_mmap: true,
    });
    loaded = { path: model.filePath, context };
    modelResidencyManager.register(spec, unload);
    return context;
  });
}

/** Every text's score against the question, best first. */
export async function rerank(model: DownloadedModel, query: string, documents: string[]): Promise<{ index: number; score: number }[]> {
  const context = await contextFor(model);
  return besideReplies(() => context.rerank(query, documents));
}
