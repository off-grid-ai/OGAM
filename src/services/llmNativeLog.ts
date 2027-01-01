/** The engine's own log lines, in this app's log ([LLM-NATIVE]), so a problem report says what the engine said. */
import { onEngineLog } from '@ogai/react-native';
import logger from '../utils/logger';

/**
 * Lines llama.cpp writes once per tensor while it loads a model, and once per graph node. Each log line is a write to
 * a file on the JS thread: on device thousands of them froze the app and the load timed out after 120 s.
 */
const PER_TENSOR_NOISE =
  /create_tensor|loading tensor|done_getting_tensors|load_tensors:|llama_graph_n_input_tensors/;

let started = false;

/** Start once. Safe to call again. */
export function ensureNativeLogCapture(): void {
  if (started) return;
  started = true;
  try {
    // OGAI-E has already taken out the lines that carry the reply's own words.
    onEngineLog((severity, text) => {
      if (severity === 'error' || severity === 'warn' || !PER_TENSOR_NOISE.test(text)) logger.log(`[LLM-NATIVE] ${severity}: ${text}`);
    });
  } catch (e) {
    logger.warn('[LLM-NATIVE] could not enable native log passthrough', e);
  }
}
