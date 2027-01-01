import { draftingFor, writesAhead, type Drafting } from '@ogai/react-native';
import logger from '../utils/logger';
import { readModelHeader } from './modelHeader';
import { installedMtpHeadPath } from './mtpHeads';
import { installedDraftHead } from './draftHeads';
import type { SpeculativeMode } from '../types/speculative';

/** Whether a model can write several words at once by itself, from its header (read once per file): the chat suggests it. */
export async function modelSupportsMtp(modelPath: string | undefined): Promise<boolean> {
  if (!modelPath) return false;
  const supports = writesAhead(await readModelHeader(modelPath));
  logger.log(`[MTP-SM] ${modelPath.split('/').pop()} declares MTP=${supports}`);
  return supports;
}

/** How this load writes several words at once: what the person chose and the files beside the model, as OGAI-E can use them. */
export async function resolveSpeculative(
  modelPath: string,
  requested: boolean | undefined,
  choice: { mode?: SpeculativeMode; max?: number } = {},
): Promise<Drafting | undefined> {
  if (!requested) return undefined;
  const { mode = 'mtp', max } = choice;
  const drafting = draftingFor({
    mode,
    max: max || undefined,
    header: mode === 'mtp' ? await readModelHeader(modelPath) : null,
    mtpHead: mode === 'mtp' ? await installedMtpHeadPath(modelPath) : undefined,
    head: mode === 'head' ? (await installedDraftHead(modelPath)) ?? undefined : undefined,
  });
  if (!drafting) logger.log(`[MTP-SM] ${mode} requested but this model has no layers or head for it: not enabling`);
  return drafting;
}
