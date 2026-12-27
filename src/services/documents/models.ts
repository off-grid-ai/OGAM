// EmbedPort for the phone: the built-in MiniLM-L6 model on llama.rn (the same family desktop
// indexes documents with), or the embedding model the person chose instead. Vectors are normalised so the shared ranking can
// compare them by dot product. Document search ranks by keywords and vectors; an imported
// reranker (services/reranker.ts) answers only the Gateway.

import type { EmbedPort } from '@offgrid/rag/documents';
import { EMBEDDING_MODEL_FILENAME, embeddingService } from '../rag/embedding';
import { NPU_SEARCH_MODEL } from '../huggingFaceModelBrowser';

/** The built-in model and its copy for the AI chip: one scale, measured on both (DocumentTurnService). */
const MINILM_L6 = new Set<string>([EMBEDDING_MODEL_FILENAME, NPU_SEARCH_MODEL.id]);
const MINILM_L6_ANSWERS_FROM = { sentence: 0.4, passage: 0.15 };

function normalise(vector: number[]): number[] {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  return vector.map((value) => value / norm);
}

async function ready(): Promise<void> {
  if (!embeddingService.isLoaded()) await embeddingService.load();
}

export const documentEmbedder: EmbedPort = {
  get embedder() {
    return embeddingService.getModelId();
  },
  get answersFrom() {
    return MINILM_L6.has(embeddingService.getModelId()) ? MINILM_L6_ANSWERS_FROM : undefined;
  },
  async embedPassages(texts) {
    await ready();
    return (await embeddingService.embedBatch(texts)).map(normalise);
  },
  async embedQuery(text) {
    await ready();
    return normalise(await embeddingService.embed(text));
  },
};
