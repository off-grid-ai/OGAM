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
 * The rule is backend-agnostic and needs no per-model file list:
 *  - required base files (present + non-zero): pos_emb.bin, token_emb.bin, tokenizer.json
 *  - the primary UNet: unet.mnn (mnn) or unet.bin (qnn)
 *  - MNN split-weight pairing: every `*.mnn` graph must have its non-zero `*.mnn.weight`
 *    (this is what catches a dropped 156MB `clip_v2.mnn.weight`).
 * coreml (iOS) uses a different layout validated elsewhere, so it's not checked here.
 */
import RNFS from 'react-native-fs';
import { statFile } from '../utils/fileStat';
import { getSDImagePackFiles, isSDImageWeight, validateSDCheckpointFile } from './huggingFaceModelBrowser';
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

/** Folders below the model's own that its files may sit in. */
const MODEL_DIR_DEPTH = 4;

const BASE_REQUIRED = ['pos_emb.bin', 'token_emb.bin', 'tokenizer.json'] as const;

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

  const sizeByName = new Map<string, number>();
  for (const f of files) if (f.isFile) sizeByName.set(f.name, f.size);

  if (backend === 'sd') {
    const packFiles = getSDImagePackFiles([...sizeByName.keys()]);
    if (!packFiles) return { complete: false, missing: ['image model pack'] };
    const missing = packFiles.filter(file => (sizeByName.get(file.path) ?? 0) <= 0).map(file => file.path);
    return { complete: missing.length === 0, missing };
  }

  const missing: string[] = [];
  const requirePresent = (name: string): void => {
    const size = sizeByName.get(name);
    if (size == null || size <= 0) missing.push(name);
  };

  BASE_REQUIRED.forEach(requirePresent);
  requirePresent(backend === 'mnn' ? 'unet.mnn' : 'unet.bin');

  // The clip graph the native server always loads. It may be clip_v2.mnn (upgraded) or
  // clip.mnn (base) for both backends; qnn additionally accepts a self-contained clip.bin
  // (LocalDreamModule falls back to clip.bin when no .mnn clip is present). Require the
  // graph itself here because the mnn split-weight loop below only fires for graphs that
  // ARE present — a dropped clip GRAPH would otherwise slip through.
  const requireClip = (): void => {
    const hasClip =
      (sizeByName.get('clip_v2.mnn') ?? 0) > 0 ||
      (sizeByName.get('clip.mnn') ?? 0) > 0 ||
      (backend === 'qnn' && (sizeByName.get('clip.bin') ?? 0) > 0);
    if (!hasClip) missing.push('clip_v2.mnn');
  };

  if (backend === 'mnn') {
    // mnn always passes --clip + --vae_decoder; --vae_encoder is optional (native adds it
    // only when present), so it is NOT required.
    requirePresent('vae_decoder.mnn');
    requireClip();
    // MNN split-weight pairing: an MNN graph is useless without its `*.mnn.weight`. This is
    // an MNN-FORMAT concern ONLY. QNN packages ship clip_v2.mnn as a MONOLITHIC graph with
    // weights baked in — there is no `.weight` sibling (verified against the xororz/sd-qnn
    // zip and a working on-device qnn model). Running this loop for qnn demanded a
    // clip_v2.mnn.weight that never exists, so every fresh QNN download failed the integrity
    // gate as "incomplete/corrupted" and surfaced a bogus "connection dropped" alert — even
    // though the download and extraction were perfect (Android-only: iOS is coreml).
    for (const [name, size] of sizeByName) {
      if (name.endsWith('.mnn') && size > 0) {
        const weight = `${name}.weight`;
        const weightSize = sizeByName.get(weight);
        if (weightSize == null || weightSize <= 0) missing.push(weight);
      }
    }
  } else {
    // qnn: primary is unet.bin (native binary format), vae_decoder.bin is always loaded, and
    // clip is a self-contained graph (no split weight). Mirror the mnn required set in .bin
    // form; vae_encoder is optional (native adds --vae_encoder only when present).
    requirePresent('vae_decoder.bin');
    requireClip();
  }

  return { complete: missing.length === 0, missing: [...new Set(missing)] };
}

/**
 * Locate the resolved model dir (the one containing the UNet) — mirrors the native
 * LocalDreamModule.resolveModelDir: check `modelPath` itself, then its subfolders.
 * Returns null if no UNet marker is found anywhere.
 */
export async function resolveImageModelDir(modelPath: string, backend: ImageBackend): Promise<string | null> {
  const marker = backend === 'mnn' ? 'unet.mnn' : 'unet.bin';
  const hasMarker = async (dir: string): Promise<boolean> => {
    // qnn models also ship a clip_v2.mnn; the marker that disambiguates is the unet.
    try {
      if (backend === 'sd') {
        return (await RNFS.readDir(dir)).some(file => file.isFile() && isSDImageWeight(file.name));
      }
      return await RNFS.exists(`${dir}/${marker}`);
    } catch { return false; }
  };
  // As deep as the engine looks (LocalDreamModule.resolveModelDir). DreamShaper, MeinaMix, DarkSushi and
  // SuperInvincible sit three folders down (Name/output_512/qnn_models_8gen2): one level short, every
  // download of them was thrown away as incomplete.
  const search = async (dir: string, below: number): Promise<string | null> => {
    if (await hasMarker(dir)) return dir;
    if (below === 0) return null;
    let items: ReadDirItem[];
    try { items = await RNFS.readDir(dir); } catch { return null; }
    for (const item of items) {
      const found = item.isDirectory() ? await search(item.path, below - 1) : null;
      if (found) return found;
    }
    return null;
  };
  return search(modelPath, MODEL_DIR_DEPTH);
}

/**
 * IO wrapper: resolve the model dir under `modelPath` and validate its contents.
 * When the UNet marker can't be found at all, that's itself an incomplete extraction.
 */
export async function validateImageModelDir(modelPath: string, backend: ImageBackend): Promise<IntegrityResult> {
  if (backend === 'coreml') return { complete: true, missing: [] };
  const dir = await resolveImageModelDir(modelPath, backend);
  if (!dir) return { complete: false, missing: [backend === 'sd' ? 'image model pack' : backend === 'mnn' ? 'unet.mnn' : 'unet.bin'] };
  let items: ReadDirItem[];
  try { items = await RNFS.readDir(dir); } catch { return { complete: false, missing: ['<unreadable model dir>'] }; }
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
