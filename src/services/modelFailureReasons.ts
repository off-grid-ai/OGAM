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
  | 'unloadable-file' // the file is damaged or of a kind the engine cannot read
  | 'load-threw'; // the native load attempt failed

/** Map a thrown load error to a typed reason (the one place this heuristic lives). */
export function reasonFromLoadError(err: unknown): ModelNotReadyReason {
  // The engine says what failed when it knows (llmHelpers' loadFailure); trust that over the wording.
  const typed = (err as { loadFailure?: string } | null)?.loadFailure;
  if (typed === 'out-of-memory') return 'insufficient-memory';
  if (typed === 'unloadable-file') return 'unloadable-file';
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
        title: "This model file can't be loaded",
        message:
          "This model file can't be loaded (damaged or unsupported). " +
          'Delete it on the Models screen and download it again, or choose another model.',
      };
    case 'load-threw':
    default:
      return {
        title: 'Failed to load model',
        message: detail
          ? `The model failed to load: ${detail}`
          : 'The model failed to load. Please try again.',
      };
  }
}
