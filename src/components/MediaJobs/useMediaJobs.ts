import { useEffect, useState, useSyncExternalStore } from 'react';
import { videoSeam } from '../../bootstrap/videoSeam';
import { imageGenerationService } from '../../services/imageGenerationService';
import type { ImageGenerationState } from '../../services/imageGenerationTypes';
import { isMediaFailure, useModelFailureStore, type ModelFailure } from '../../stores/modelFailureStore';

interface ImageJobView {
  state: ImageGenerationState;
  /** Null until two steps have set a pace. */
  remainingMs: number | null;
}

export interface MediaJobs {
  image: ImageJobView | null;
  video: { conversationId: string | null; fraction: number | null; stopping: boolean } | null;
  /** Pictures and clips that failed in this chat. */
  failures: ModelFailure[];
  count: number;
  /** 0 to 1, or null while nothing can be measured. With two jobs, the one shown first. */
  fraction: number | null;
}

interface Pace {
  startedAt: number;
  startStep: number;
  remainingMs: number | null;
}

/** The pace of the steps seen so far: the first one also loads and compiles, so it is the start line, not a lap. */
export function nextPace(pace: Pace | null, progress: ImageGenerationState['progress'], now: number): Pace | null {
  if (!progress) return null;
  if (!pace || progress.step <= pace.startStep) return { startedAt: now, startStep: progress.step, remainingMs: null };
  const laps = progress.step - pace.startStep;
  if (laps < 2) return pace;
  return { ...pace, remainingMs: ((now - pace.startedAt) / laps) * Math.max(0, progress.totalSteps - progress.step) };
}

function useImageJob(): ImageJobView | null {
  const [job, setJob] = useState<{ state: ImageGenerationState; pace: Pace | null }>(() => {
    const state = imageGenerationService.getState();
    return { state, pace: nextPace(null, state.progress, Date.now()) };
  });
  useEffect(
    () => imageGenerationService.subscribe(state =>
      setJob(previous => ({ state, pace: nextPace(previous.pace, state.progress, Date.now()) }))),
    [],
  );
  return job.state.isGenerating ? { state: job.state, remainingMs: job.pace?.remainingMs ?? null } : null;
}

const share = (done: number, total: number): number | null => (total > 0 ? Math.min(1, done / total) : null);

/** What this phone is making now, and what failed in this chat. Read by the chat header's media icon and its sheet. */
export function useMediaJobs(conversationId?: string | null): MediaJobs {
  const image = useImageJob();
  const clip = useSyncExternalStore(videoSeam.subscribe, videoSeam.job);
  const video = clip?.phase === 'running'
    ? { conversationId: clip.conversationId ?? null, fraction: clip.progress ? share(clip.progress.step, clip.progress.total) : null, stopping: !!clip.error }
    : null;
  const all = useModelFailureStore(s => s.failures);
  const failures = all.filter(f => isMediaFailure(f) && (!f.conversationId || f.conversationId === conversationId));
  const progress = image?.state.progress;
  return {
    image,
    video,
    failures,
    count: (image ? 1 : 0) + (video ? 1 : 0),
    fraction: image ? (progress ? share(progress.step, progress.totalSteps) : null) : video?.fraction ?? null,
  };
}
