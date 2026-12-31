import { isDraftModelFile, isImatrixFile, isLoraFile, isMtpHeadFile, splitGgufPartNames } from '@offgrid/models';
import RNFS from 'react-native-fs';
import { statFile } from '../utils/fileStat';
import logger from '../utils/logger';

/**
 * GGUF magic number — first 4 bytes of every valid GGUF file.
 * Used to detect corrupted or truncated model files before loading.
 */
const GGUF_MAGIC = 'GGUF';

/** Minimum plausible GGUF file size (header + at least some tensors) */
const MIN_GGUF_FILE_SIZE = 1024; // 1 KB

function decodeLittleEndianUint32(bytes: string): number | null {
  if (bytes.length < 4) return null;
  const byteValues = Array.from(bytes)
    .slice(0, 4)
    .map(char => char.charCodeAt(0));
  return byteValues.reduce(
    (sum, value, index) => sum + value * 256 ** index,
    0,
  );
}

/**
 * Validate that a model file is a plausible GGUF file.
 * Checks magic bytes and minimum file size to catch corrupted/truncated downloads.
 */
/** Why a split model cannot load from its first part (a part is not beside it), or null when it can. */
async function missingSplitPartReason(modelPath: string): Promise<string | null> {
  const parts = splitGgufPartNames(modelPath);
  // statFile says null for a folder it could not read too: only a part the phone says is not there is missing.
  const present = await Promise.all(parts.slice(1).map(async part =>
    !!(await statFile(part)) || await RNFS.exists(part).catch(() => true)));
  const missing = parts.slice(1).filter((_, i) => !present[i]).map(part => part.split('/').pop());
  if (missing.length === 0) return null;
  return `This model comes in ${parts.length} parts and ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. Download it again to fetch the missing part.`;
}

export async function validateModelFile(
  modelPath: string,
): Promise<{ valid: boolean; reason?: string; missingPart?: boolean }> {
  // An MTP head or a draft model carries only the extra layers that speed a model up. Loaded on its
  // own, the engine builds the graph with no main weights and crashes the app (null tensor in the
  // Qwen3.5 linear-attention layers), so it is refused before it reaches the engine.
  if (isMtpHeadFile(modelPath) || isDraftModelFile(modelPath)) {
    return {
      valid: false,
      reason: 'This file only speeds up another model. It cannot run on its own.',
    };
  }
  // A LoRA adapter holds only the changes to another model's weights.
  if (isLoraFile(modelPath)) {
    return { valid: false, reason: 'This file is an add-on for another model. It cannot run on its own.' };
  }
  // An importance matrix is the quantizer's calibration data: it has no model weights at all.
  if (isImatrixFile(modelPath)) {
    return {
      valid: false,
      reason: 'This file is calibration data for making a model, not a model. Choose one of the sizes instead.',
    };
  }
  try {
    const facts = await statFile(modelPath);
    if (!facts) {
      return { valid: false, reason: `Model file not found at: ${modelPath}` };
    }
    if (!facts.isFile) {
      return { valid: false, reason: `Model path is not a file: ${modelPath}` };
    }
    const missingPart = await missingSplitPartReason(modelPath);
    if (missingPart) return { valid: false, reason: missingPart, missingPart: true };
    const fileSize = facts.size;
    const fileSizeMB = (fileSize / (1024 * 1024)).toFixed(1);
    logger.log(`[LLM] Validating model: ${modelPath}`);
    logger.log(`[LLM] Model file size: ${fileSizeMB}MB (${fileSize} bytes)`);
    if (fileSize < MIN_GGUF_FILE_SIZE) {
      return {
        valid: false,
        reason: `Model file too small (${fileSize} bytes) — likely corrupted or incomplete download`,
      };
    }
    // Read first 4 bytes to check GGUF magic number.
    // RNFS.read() has an iOS bridging bug with NSInteger arguments on
    // react-native-fs 2.x, so we catch and skip the magic check if it fails.
    // llama.rn will still validate the file format natively on load.
    let header: string | undefined;
    try {
      header = await RNFS.read(modelPath, 4, 0, 'ascii');
    } catch (readErr) {
      logger.warn(
        '[LLM] RNFS.read() failed for magic check, skipping header validation:',
        readErr,
      );
    }
    if (header !== undefined && !header.startsWith(GGUF_MAGIC)) {
      return {
        valid: false,
        reason: `Invalid model file — not a GGUF file (header: ${header})`,
      };
    }
    if (header !== undefined) {
      logger.log(`[LLM] GGUF magic OK`);
    }
    // Try to read GGUF version (bytes 4-7, little-endian uint32)
    try {
      const versionBytes = await RNFS.read(modelPath, 4, 4, 'ascii');
      if (versionBytes) {
        const version = decodeLittleEndianUint32(versionBytes);
        if (version !== null) logger.log(`[LLM] GGUF version: ${version}`);
      }
    } catch (_e) {
      // Non-critical, just skip
    }
    // Log the model filename for easier identification
    const filename = modelPath.split('/').pop() || modelPath;
    logger.log(`[LLM] Model filename: ${filename}`);
    return { valid: true };
  } catch (e: any) {
    return {
      valid: false,
      reason: `Failed to validate model file: ${e?.message || e}`,
    };
  }
}
