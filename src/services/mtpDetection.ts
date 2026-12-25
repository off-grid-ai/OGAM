import logger from '../utils/logger';
import { modelDeclaresMtp } from '../utils/mtpSupport';
import { readModelHeader } from './modelHeader';
import { installedMtpHeadPath } from './mtpHeads';
import { installedDraftHead } from './draftHeads';
import type { SpeculativeMode } from '../types/speculative';

/**
 * The I/O half of "can this model draft its own tokens": read the GGUF's self-declared metadata and
 * hand it to the pure rule. The header read is cached per path (modelHeader), which is what lets
 * the chat suggest MTP without the user hunting through settings.
 */
export async function modelSupportsMtp(modelPath: string | undefined): Promise<boolean> {
  if (!modelPath) return false;
  const supports = modelDeclaresMtp(await readModelHeader(modelPath));
  logger.log(`[MTP-SM] ${modelPath.split('/').pop()} declares MTP=${supports}`);
  return supports;
}

/** What the engine is asked for when a load speculates. */
export interface SpeculativePlan {
  type: 'mtp' | 'ngram-cache' | 'draft-dflash' | 'draft-eagle3';
  /** The separate draft file, when the type needs one. */
  draftPath?: string;
}

/**
 * Whether this load may actually speculate, and with what: the user asked for it AND the model can
 * do it. Passing MTP to a model without draft layers is not the harmless no-op llama.rn's docs
 * imply — on iOS it left the context wedged, every completion failing with "Exception in host
 * function. Context is busy" (device-confirmed). The setting states a preference; this is the one
 * place that decides whether the engine can honour it. N-gram needs nothing from the model.
 */
export async function resolveSpeculative(
  modelPath: string,
  requested: boolean | undefined,
  mode: SpeculativeMode = 'mtp',
): Promise<SpeculativePlan | null> {
  if (!requested) return null;
  if (mode === 'ngram') return { type: 'ngram-cache' };
  if (mode === 'head') {
    const head = await installedDraftHead(modelPath);
    if (!head) logger.log('[MTP-SM] draft head requested but none installed fits this model — not enabling');
    return head ? { type: head.type, draftPath: head.path } : null;
  }
  // A downloaded MTP head brings its own draft layers, so the model needs none of its own.
  const draftPath = await installedMtpHeadPath(modelPath);
  if (draftPath) return { type: 'mtp', draftPath };
  if (await modelSupportsMtp(modelPath)) return { type: 'mtp' };
  logger.log('[MTP-SM] speculative requested but this model has no draft layers or head — not enabling');
  return null;
}
