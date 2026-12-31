/**
 * Pure model-failure reason + copy — the single source for "map a load error to a
 * typed reason" and "the user-facing copy for a reason". UI-FREE on purpose: both
 * the service layer (modelFailureHandler) and the screen layer (modelReadiness'
 * alert path) depend on it, so it must not import any component/UI module. (When
 * this lived in the screen module, importing it from a service dragged the
 * components barrel → ModelCard → native vector-icons into non-UI test envs.)
 */

export type ModelNotReadyReason =
  | 'no-model-selected' // no text model is selected/active for this chat
  | 'not-downloaded' // the selected model is not on disk
  | 'insufficient-memory' // could not fit the model in the residency budget
  | 'too-big-for-phone' // needs more memory than the phone has; freeing memory cannot help
  | 'load-in-progress' // a load is already running; do not start a second
  | 'unloadable-file' // the file is damaged
  | 'unsupported-model' // a whole file of a kind this app cannot run: a fresh copy fails the same
  | 'needs-update' // newer than this version of the app
  | 'load-threw'; // the native load attempt failed

/** Codes (utils/modelLoadCause) of a whole file of a kind this engine cannot run: a fresh copy fails the same. */
export const WRONG_KIND: ReadonlySet<string> = new Set(['model_unsupported', 'not_a_chat_model']);

/** Codes that say nothing about the file: it is not worth gigabytes again. */
const NOT_THE_FILE: ReadonlySet<string> = new Set(['engine_start_failed', 'model_load_unexplained']);

/** Map a thrown load error to a typed reason (the one place this heuristic lives). */
export function reasonFromLoadError(err: unknown): ModelNotReadyReason {
  // The engine says what failed when it knows (llmHelpers' loadFailure); trust that over the wording.
  const typed = (err as { loadFailure?: string } | null)?.loadFailure;
  if (typed === 'out-of-memory') return 'insufficient-memory';
  if (typed === 'unloadable-file') {
    const code = (err as { code?: string }).code ?? '';
    if (code === 'engine_outdated') return 'needs-update';
    if (WRONG_KIND.has(code)) return 'unsupported-model';
    return NOT_THE_FILE.has(code) ? 'load-threw' : 'unloadable-file';
  }
  if (typed === 'too-big-for-phone') return 'too-big-for-phone';
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found|no such file|missing|does not exist/i.test(msg)) return 'not-downloaded';
  // "Insufficient credits" from a remote server is not memory: only memory or RAM words count.
  if (/memory|\bram\b|\boom\b|jetsam/i.test(msg)) return 'insufficient-memory';
  return 'load-threw';
}

/** User-facing alert copy for a not-ready reason (the one place this copy lives). */
export function modelNotReadyAlert(
  reason: ModelNotReadyReason,
  detail?: string,
): { title: string; message: string } {
  switch (reason) {
    case 'no-model-selected':
      return { title: 'No model selected', message: 'Choose a text model to start chatting.' };
    case 'not-downloaded':
      return {
        title: 'Model not downloaded',
        message: "That model isn't on your device yet. Download it from the Models screen.",
      };
    case 'insufficient-memory':
      return {
        title: 'Not enough memory',
        message:
          `${detail ? `${detail}\n\n` : ''}` +
          // The card's own button frees our models; no button is named here, because its label differs.
          'Close other apps to free up memory, then try again.',
      };
    case 'too-big-for-phone':
      return {
        title: 'Too big for this phone',
        message: detail ?? 'This model needs more memory than this phone has. Choose a smaller model.',
      };
    case 'load-in-progress':
      return {
        title: 'Still loading',
        message: 'The model is still loading. Give it a moment, then try again.',
      };
    case 'unloadable-file':
      return {
        title: "This model's file is damaged",
        message: 'Delete it on the Models screen and download it again, or choose another model.',
      };
    case 'unsupported-model':
      return { title: "This model can't run here", message: 'Choose another model to carry on.' };
    case 'needs-update':
      return {
        title: 'This model needs a newer app',
        message: 'Update the app to use this model, or choose another one.',
      };
    case 'load-threw':
    default:
      return {
        title: "The model didn't load",
        message: detail ?? 'Try again, or choose another model.',
      };
  }
}
