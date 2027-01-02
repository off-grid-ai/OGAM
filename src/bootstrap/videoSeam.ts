import { callHook, hasHook, HOOKS } from './hookRegistry';

/** What core shows of a clip being made. Pro's status draws the rest. */
export interface VideoJob {
  id?: string | null;
  phase: string;
  conversationId?: string | null;
  progress?: { step: number; total: number } | null;
  /** Why it is on its way out: being stopped, or paused with the app away. */
  error?: string | null;
}

/** The code of a clip refused because no video model is chosen: the way on is Models. */
export const NO_VIDEO_MODEL = 'no_video_model';

const nothingToHear = () => undefined;

/**
 * Core's only way to reach video. Video is Pro: Pro registers the hooks, and free builds (or Pro
 * that ended) get the quiet defaults here - nothing is busy, nothing is pending, nothing to stop.
 */
export const videoSeam = {
  available: (): boolean => hasHook(HOOKS.videoGenerate),
  isBusy: (): boolean => callHook<boolean>(HOOKS.videoIsBusy) === true,
  job: (): VideoJob | null => callHook<VideoJob>(HOOKS.videoJob) ?? null,
  /** The chat a film (an Extend, a new angle, a story) is being made for. Its card there has the progress. */
  filmChat: (): string | null => callHook<string | null>(HOOKS.videoFilmChat) ?? null,
  subscribe: (listener: () => void): (() => void) =>
    callHook<() => void>(HOOKS.videoJobSubscribe, listener) ?? nothingToHear,
  hasPending: (): boolean => callHook<boolean>(HOOKS.videoHasPending) === true,
  cancel: (): Promise<void> =>
    callHook<Promise<void>>(HOOKS.videoCancel) ?? Promise.resolve(),
  generate: (input: {
    prompt: string;
    conversationId: string;
    initImagePath?: string;
    /** A shared video style id: its words go after the prompt once the turn is known to be a clip. */
    styleId?: string;
  }): Promise<unknown> =>
    callHook<Promise<unknown>>(HOOKS.videoGenerate, input) ??
    Promise.reject(new Error('Video needs Off Grid AI Pro.')),
  defer: (
    conversationId: string,
    input: { prompt: string; film?: boolean; startImage?: 'last_image' },
  ): void => {
    if (!hasHook(HOOKS.videoDefer))
      throw new Error('Video needs Off Grid AI Pro.');
    callHook(HOOKS.videoDefer, conversationId, input);
  },
  finishDeferred: (conversationId: string, stopped: boolean): Promise<void> =>
    callHook<Promise<void>>(HOOKS.videoFinishDeferred, conversationId, stopped) ??
    Promise.resolve(),
  discardDeferred: (conversationId: string): void => {
    callHook(HOOKS.videoDiscardDeferred, conversationId);
  },
};
