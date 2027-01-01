import { modelInfo } from '@ogai/react-native';
import logger from '../utils/logger';

/**
 * The GGUF header a model publishes about itself, read once per path. `modelInfo` reads
 * the header only (it does not load the model), so this is cheap enough for the load path and the
 * chat screen. A file's header cannot change under us, and an unreadable file is cached as null so
 * a broken path is not re-read on every render.
 */
const cache = new Map<string, Record<string, unknown> | null>();

/** The header when it has been read already. */
export const knownModelHeader = (modelPath: string | undefined): Record<string, unknown> | null =>
  (modelPath && cache.get(modelPath)) || null;

export async function readModelHeader(modelPath: string | undefined): Promise<Record<string, unknown> | null> {
  if (!modelPath) return null;
  if (cache.has(modelPath)) return cache.get(modelPath) ?? null;
  let header: Record<string, unknown> | null = null;
  try {
    header = await modelInfo(modelPath);
  } catch (error) {
    logger.warn('[GGUF] could not read model metadata:', error);
  }
  cache.set(modelPath, header);
  return header;
}
