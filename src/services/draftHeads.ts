import RNFS from 'react-native-fs';
import { isDraftModelFile } from '@offgrid/models';
import { readModelHeader } from './modelHeader';

/**
 * A draft head file (the DFlash family, EAGLE-3) made for one model and kept beside it. The file
 * says what it is and which model it fits: its architecture names the engine's type, and it must
 * read hidden states of the model's own size.
 */
export type DraftHeadType = 'draft-dflash' | 'draft-eagle3';
export interface DraftHead { path: string; type: DraftHeadType }

const HEAD_TYPES: Record<string, DraftHeadType> = { dflash: 'draft-dflash', eagle3: 'draft-eagle3' };

function hiddenSize(header: Record<string, unknown> | null, forTarget: boolean): number | null {
  const arch = String(header?.['general.architecture'] ?? '');
  const value = (forTarget ? header?.[`${arch}.target_hidden_size`] : undefined) ?? header?.[`${arch}.embedding_length`];
  const size = Number.parseInt(String(value), 10);
  return Number.isFinite(size) ? size : null;
}

/** The draft head installed for a model, or null when none of the files beside it fits. */
export async function installedDraftHead(modelPath: string | undefined): Promise<DraftHead | null> {
  if (!modelPath) return null;
  const files = await RNFS.readDir(modelPath.slice(0, modelPath.lastIndexOf('/'))).catch(() => []);
  const candidates = files.filter(file =>
    /\.gguf$/i.test(file.name) && (isDraftModelFile(file.name) || /eagle-?3/i.test(file.name)));
  if (candidates.length === 0) return null;
  const size = hiddenSize(await readModelHeader(modelPath), false);
  for (const file of candidates) {
    const header = await readModelHeader(file.path);
    const type = HEAD_TYPES[String(header?.['general.architecture'] ?? '')];
    if (type && size !== null && hiddenSize(header, true) === size) return { path: file.path, type };
  }
  return null;
}
