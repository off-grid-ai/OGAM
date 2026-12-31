/**
 * llama.cpp native-log passthrough.
 *
 * rnllama collapses every load failure to a generic "Failed to load model" — the
 * REAL reason (e.g. "error loading model: missing tensor blk.0.altup_proj", or
 * "unknown model architecture", or "tensor 'x' has wrong size") is written by
 * llama.cpp to its own log and otherwise lost. This enables that log ONCE, streams
 * it to our logger under [LLM-NATIVE], and keeps a small ring buffer so a load
 * failure can attach the actual reason to the error it throws. Model-load failures
 * are then never opaque again.
 */
import { onEngineLog } from '@ogai/react-native';
import logger from '../utils/logger';
import { loadCauseCode } from '../utils/modelLoadCause';

const RING_SIZE = 40;

/**
 * Lines llama.cpp emits once PER TENSOR while loading a model - hundreds to thousands of them.
 *
 * They must not reach our logger, because logger.log appends to the on-device log file: thousands of
 * file writes on the JS thread, in the middle of the load they describe. On device that starved the
 * load itself - the app looked frozen (112% CPU, no ANR) and the text model then failed with
 * "loading timed out after 120s".
 *
 * They are still kept in the ring buffer, which is the point of this passthrough: a load failure can
 * attach the real reason. The ring is memory and costs nothing; the file is what hurt.
 */
// `llama_graph_n_input_tensors` names one graph node per line (hundreds per load): it filled the whole
// Report a problem view and pushed every useful line out.
const PER_TENSOR_NOISE =
  /create_tensor|loading tensor|done_getting_tensors|load_tensors:|llama_graph_n_input_tensors/;

const recent: string[] = [];
let started = false;

/** Enable llama.cpp native logging once and capture it. Safe to call repeatedly. */
export function ensureNativeLogCapture(): void {
  if (started) return;
  started = true;
  try {
    // OGAI-E has already taken out the lines that carry the reply's own words.
    onEngineLog((severity, text) => {
      const line = `${severity}: ${text}`;
      // Ring every line: this is what makes a load failure explain itself.
      recent.push(line);
      if (recent.length > RING_SIZE) recent.shift();
      // File only when it is worth a write. Anything not per-tensor still goes through, so
      // architecture errors, missing tensors and wrong sizes are as visible as they ever were.
      if (severity === 'error' || severity === 'warn' || !PER_TENSOR_NOISE.test(line)) {
        logger.log(`[LLM-NATIVE] ${line}`);
      }
    });
  } catch (e) {
    logger.warn('[LLM-NATIVE] could not enable native log passthrough', e);
  }
}

/** The most recent native-log lines, for attaching the real reason to a load error. */
export function recentNativeLog(n = 12): string {
  return recent.slice(-n).join('\n');
}

/** Clear the ring buffer (e.g. right before a fresh load attempt). */
export function resetNativeLogCapture(): void {
  recent.length = 0;
}

/** The error for a model file that cannot be opened as it is, with its cause as a code. */
export function unloadableFile(message: string): Error & { loadFailure: 'unloadable-file'; code: string } {
  return Object.assign(new Error(message), { loadFailure: 'unloadable-file' as const, code: loadCauseCode(message) });
}

/** What the person is told, by cause. The engine's own words are for the report (`detail` and the log), never the screen. */
const WHY_NOT_LOADED: Readonly<Record<string, string>> = {
  out_of_memory: 'This model needs more memory than this phone has free. Close other apps, or pick a smaller model.',
  engine_outdated: 'This model is newer than this version of the app. Update the app, or pick another model.',
  model_file_damaged: "This model's file is damaged. Download it again, or pick another model.",
  model_unsupported: "This app can't run this model. Pick another one.",
  not_a_chat_model: "This file isn't a chat model. Pick another one.",
};

/**
 * The error for a model neither GPU nor CPU could open, typed by its cause so the app does not guess from
 * the wording. `code` says which cause, for the screens and the numbers. `engineCode` is OGAI-E's own
 * verdict: a model of a kind newer than the engine is not a damaged file, and a fresh copy fails the same.
 */
export function loadFailure(contextLength: number, detail: string, engineCode?: string): Error & { loadFailure: 'out-of-memory' | 'unloadable-file'; code: string; detail: string } {
  // The whole buffer, not only the lines in `detail`: a memory refusal can come well before the last line.
  const code = engineCode === 'engine_outdated' ? engineCode : loadCauseCode(`${detail}\n${recent.join('\n')}`);
  const technical = `Failed to load model at selected context ${contextLength}.\n\n${detail}`;
  logger.error(`[LLM] ${technical}`);
  return Object.assign(new Error(WHY_NOT_LOADED[code] ?? "This model didn't open. Try again, or pick another model."), {
    loadFailure: code === 'out_of_memory' ? 'out-of-memory' as const : 'unloadable-file' as const,
    code,
    detail: technical,
  });
}
