/**
 * Why a model would not open, read from what the engine (or our own file check) says into one fixed code.
 * The one table for it: the load error carries the code, and the numbers use the same words. Only the code
 * is ever sent, never the text it was read from.
 */

/** What llama.cpp says when it could not get the memory it asked for. Any other refusal is not memory. */
export const ALLOCATION_FAILURE = /failed to allocate|out of memory|\bOOM\b|cannot allocate|unable to allocate|alloc(ation)? fail/i;

/** First match wins: a file cut short can also be missing its last tensors, so damage is asked first. */
export const LOAD_CAUSES: ReadonlyArray<readonly [RegExp, string]> = [
  [ALLOCATION_FAILURE, 'out_of_memory'],
  // Cut short, an error page saved as a model, or bytes that are not a model file.
  [/bad magic|(invalid|failed to read) magic|not a GGUF|too small \(|truncated|corrupt|incomplete download|within (the )?file bounds|invalid data|failed to read (header|key-value|tensor)/i, 'model_file_damaged'],
  // A whole file, but of a kind this engine cannot run.
  [/unknown (model )?arch|unsupported (model|arch|gguf|file)|unknown (pre-)?tokenizer|unknown pre-tokenizer|missing tensor|wrong (shape|size|type|array length)|key not found in model|bad GGUF version|this GGUF file version/i, 'model_unsupported'],
  [/only speeds up another model|is an add-on for another model|calibration data for making a model|cannot be used as main model/i, 'not_a_chat_model'],
];

const ENGINE_START = /failed to (create|initiali[sz]e) (the )?(\S+ )?(context|memory|backend|device|graph)|context (init|creation)/i;

/** The code for a load that neither the graphics chip nor the CPU could do. */
export function loadCauseCode(detail: string): string {
  const cause = LOAD_CAUSES.find(([pattern]) => pattern.test(detail));
  if (cause) return cause[1];
  return ENGINE_START.test(detail) ? 'engine_start_failed' : 'model_load_unexplained';
}
