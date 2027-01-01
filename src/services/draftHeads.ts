import RNFS from 'react-native-fs';
import { draftHeadFor } from '@ogai/react-native';
import { isDraftModelFile } from '@offgrid/models';
import { readModelHeader } from './modelHeader';

/**
 * A draft head file (the DFlash family, EAGLE-3) made for one model and kept beside it. OGAI-E reads from its header
 * what it is and which model it fits.
 */
export interface DraftHead { path: string; kind: 'dflash' | 'eagle3' }

/** The draft head installed for a model, or null when none of the files beside it fits. */
export async function installedDraftHead(modelPath: string | undefined): Promise<DraftHead | null> {
  if (!modelPath) return null;
  const files = await RNFS.readDir(modelPath.slice(0, modelPath.lastIndexOf('/'))).catch(() => []);
  const candidates = files.filter(file =>
    /\.gguf$/i.test(file.name) && (isDraftModelFile(file.name) || /eagle-?3/i.test(file.name)));
  if (candidates.length === 0) return null;
  const model = await readModelHeader(modelPath);
  for (const file of candidates) {
    const kind = draftHeadFor(model, await readModelHeader(file.path));
    if (kind) return { path: file.path, kind };
  }
  return null;
}
