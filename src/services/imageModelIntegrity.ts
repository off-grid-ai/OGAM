/**
 * Image-model extraction integrity — the single source of truth for "is a downloaded
 * image model actually complete on disk".
 *
 * Why this exists: a partial unzip (interrupted, killed process, a flaky zip bridge)
 * left a model missing files (observed on-device: `pos_emb.bin` + `clip_v2.mnn.weight`
 * absent from an mnn model), yet the download was marked `_ready` because nothing
 * validated the extraction. At generation time the native server then died and the app
 * showed a MISLEADING "your device may not support this backend" error — masking a
 * plain missing-file bug as a hardware/SoC problem.
 *
 * Which files a picture engine needs is OGAI-E's (missingPictureFiles). coreml (iOS) is checked elsewhere.
 */
import RNFS from 'react-native-fs';
import { missingPictureFiles, PICTURE_NETWORK, pictureModelIn } from '@ogai/react-native';
import { statFile } from '../utils/fileStat';
import { getSDImagePackFiles, validateSDCheckpointFile } from './huggingFaceModelBrowser';
import { unzip } from 'react-native-zip-archive';
import { ImageModelIncompleteError } from '../utils/modelLoadErrors';
import logger from '../utils/logger';

type ReadDirItem = Awaited<ReturnType<typeof RNFS.readDir>>[number];

export type ImageBackend = 'mnn' | 'qnn' | 'coreml' | 'sd';

export interface ImageDirEntry {
  name: string;
  /** Size in bytes. A present-but-zero file counts as missing (truncated write). */
  size: number;
  isFile: boolean;
}

export interface IntegrityResult {
  complete: boolean;
  /** File names that are absent or zero-byte. Empty when complete. */
  missing: string[];
}

/**
 * Pure completeness check over a flat listing of the RESOLVED model directory (the
 * dir that directly contains unet.mnn / unet.bin). No IO — unit-testable in isolation.
 */
export function checkImageModelFiles(files: ImageDirEntry[], backend: ImageBackend): IntegrityResult {
  // iOS CoreML models have a different structure (validated in coreMLModelUtils); a
  // non-empty dir is the most we assert here without falsely failing them.
  if (backend === 'coreml') {
    return { complete: files.some(f => f.isFile), missing: [] };
  }

  const here = files.filter(f => f.isFile);
  if (backend === 'sd') {
    const packFiles = getSDImagePackFiles(here.map(f => f.name));
    if (!packFiles) return { complete: false, missing: ['image model pack'] };
    const whole = new Set(here.filter(f => f.size > 0).map(f => f.name));
    const missing = packFiles.filter(file => !whole.has(file.path)).map(file => file.path);
    return { complete: missing.length === 0, missing };
  }
  const missing = missingPictureFiles(here, backend);
  return { complete: missing.length === 0, missing };
}

/** The folder a picture model lies in, at or below `modelPath`, or null when no picture network of this kind is there. */
export async function resolveImageModelDir(modelPath: string, backend: Exclude<ImageBackend, 'coreml'>): Promise<string | null> {
  const main = await pictureModelIn(modelPath, backend);
  return main ? main.slice(0, main.lastIndexOf('/')) : null;
}

/**
 * IO wrapper: resolve the model dir under `modelPath` and validate its contents.
 * When the UNet marker can't be found at all, that's itself an incomplete extraction.
 */
export async function validateImageModelDir(modelPath: string, backend: ImageBackend): Promise<IntegrityResult> {
  if (backend === 'coreml') return { complete: true, missing: [] };
  const unreadable: IntegrityResult = { complete: false, missing: ['<unreadable model dir>'] };
  const dir = await resolveImageModelDir(modelPath, backend);
  if (!dir && await RNFS.exists(modelPath) && !(await RNFS.readDir(modelPath).catch(() => null))) return unreadable;
  if (!dir) return { complete: false, missing: [backend === 'sd' ? 'image model pack' : PICTURE_NETWORK[backend]] };
  let items: ReadDirItem[];
  try { items = await RNFS.readDir(dir); } catch { return unreadable; }
  const files: ImageDirEntry[] = items.map(i => ({ name: i.name, size: Number(i.size) || 0, isFile: i.isFile() }));
  const result = checkImageModelFiles(files, backend);
  if (backend === 'sd' && result.complete) {
    const pack = getSDImagePackFiles(files.filter(file => file.isFile).map(file => file.name));
    if (pack?.length === 1 && !await validateSDCheckpointFile(`${dir}/${pack[0].path}`)) {
      return { complete: false, missing: ['complete SD checkpoint with image model, text encoder, and VAE'] };
    }
  }
  return result;
}

/**
 * Post-unzip completeness gate shared by the primary + resume download paths. On a
 * partial extraction, re-unzip ONCE (handles a transient interrupted write) and re-check;
 * if still incomplete, throw ImageModelIncompleteError so the caller cleans up and the
 * user retries — a partial extraction is NEVER marked `_ready`. No-op for coreml.
 */
export async function ensureImageExtractionComplete(opts: {
  backend: ImageBackend | undefined;
  modelDir: string;
  zipPath: string;
  modelId: string;
}): Promise<void> {
  const { backend, modelDir, zipPath, modelId } = opts;
  if (backend !== 'mnn' && backend !== 'qnn' && backend !== 'sd') return;
  let result = await validateImageModelDir(modelDir, backend);
  if (!result.complete) {
    logger.warn(`[ImageDownload] incomplete extraction ${modelId} missing=[${result.missing.join(',')}] — re-unzipping once`);
    await unzip(zipPath, modelDir);
    result = await validateImageModelDir(modelDir, backend);
  }
  if (!result.complete) {
    logger.warn(`[ImageDownload] extraction STILL incomplete ${modelId} missing=[${result.missing.join(',')}] — failing`);
    throw new ImageModelIncompleteError(result.missing);
  }
}

/** Check all parts before registration. Pinned packs also supply a content hash;
 * legacy descriptors retain their non-empty check because their sizes can drift. */
export async function validateMultifileComplete(
  modelDir: string,
  files: { relativePath: string; sha256?: string; expectedSize?: number }[],
): Promise<void> {
  if (files.length === 0) throw new Error('Download file list missing. Please retry.');
  for (const file of files) {
    const filePath = `${modelDir}/${file.relativePath}`;
    const size = (await statFile(filePath))?.size ?? -1;
    if (size <= 0) throw new Error(`Downloaded file missing or empty: ${file.relativePath} — tap retry`);
    if (file.expectedSize && size !== file.expectedSize) {
      throw new Error(`Downloaded file is incomplete: ${file.relativePath} — tap retry`);
    }
    if (file.sha256 && (await RNFS.hash(filePath, 'sha256')).toLowerCase() !== file.sha256.toLowerCase()) {
      throw new Error(`Downloaded file is damaged: ${file.relativePath} — tap retry`);
    }
  }
}
