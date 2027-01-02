/**
 * What the card of a clip typed in a chat says while the clip is made: the stage, the place and the time left,
 * as for an Extend. From the clip's own job, with no copy saved.
 */
import { estimateFor, runningClipStory } from '../../../pro/video/studio/filmRenderer';
import { useStudioStore } from '../../../pro/video/studio/studioStore';
import { useAppStore, useChatStore } from '../../../src/stores';
import type { GeneratedVideo } from '../../../src/types';
import { placeLabel, stageLabel, timeLeft } from '../../../pro/video/ui/studio/videoWords';

const NOW = 1_800_000_000_000;
type Job = Parameters<typeof runningClipStory>[0];
type Making = NonNullable<Job['making']>;
const making: Making = {
  request: { prompt: 'a red fox in snow', width: 480, height: 832, frames: 16, fps: 8, steps: 4 } as Making['request'],
  weight: 'wan-any.gguf',
  place: 'phone',
};
const job = (more: Partial<Job> = {}): Job => ({
  id: 'clip-1',
  phase: 'running',
  conversationId: 'chat-1',
  projectId: null,
  stage: 'generating',
  enhancedPrompt: '',
  progress: null,
  outputPath: null,
  error: null,
  startedAt: NOW,
  finishedAt: null,
  making,
  ...more,
});

it('says where it is made and how long is left, from the pace of its steps', () => {
  const story = runningClipStory(job({ readyBy: NOW + 10 * 60_000 }))!;
  expect([stageLabel(story), placeLabel(story.target), timeLeft(story, NOW)]).toEqual(['Shot 1 of 1', 'On this phone', '10 min left']);
  expect(story).toMatchObject({ format: 'portrait', clip: true, state: 'rendering' });
});

it('has a first guess before the first step, here and on a computer', () => {
  expect(timeLeft(runningClipStory(job())!, NOW)).toMatch(/^\d+ min left$/);
  const there = runningClipStory(job({ making: { ...making, place: 'computer' } }))!;
  expect(timeLeft(there, NOW)).toMatch(/^\d+ min left$/);
});

it('says so while it is being stopped', () => {
  expect(stageLabel(runningClipStory(job({ error: 'Stopping' }))!)).toBe('Stopping');
});

it("is nothing for a film's shot, which has no chat, or a clip that ended", () => {
  expect(runningClipStory(job({ conversationId: null }))).toBeUndefined();
  expect(runningClipStory(job({ phase: 'succeeded' }))).toBeUndefined();
});

describe('the first guess, before a step is done', () => {
  const TURBO = 'Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf';
  const usual = { width: 544, height: 960, frames: 17, fps: 24, steps: 4 };
  const turbo = (more = {}): Job =>
    job({ making: { request: { prompt: 'a lighthouse', ...usual, ...more } as Making['request'], weight: TURBO, place: 'phone' } });
  const minutesLeft = (clip: Job) => Number.parseInt(timeLeft(runningClipStory(clip)!, NOW)!, 10);
  /** A clip as the app keeps one it made in a chat: the file's facts, and its message with the time it took. */
  const made = (id: string, seconds: number, more: Partial<GeneratedVideo> = {}) => {
    const conversationId = useChatStore.getState().createConversation('chat-model', 'clips');
    useAppStore.getState().addGeneratedVideo({
      id, prompt: 'a lighthouse', videoPath: `/documents/${id}.mp4`, ...usual, durationSeconds: 1, guidance: 1, seed: 1,
      modelId: 'turbo', createdAt: new Date(NOW).toISOString(), conversationId, ...more,
    });
    useChatStore.getState().addMessage(conversationId, {
      role: 'assistant', content: '', attachments: [{ id, type: 'video', uri: `file:///documents/${id}.mp4` }], generationTimeMs: seconds * 1000,
    });
  };
  beforeEach(() => {
    useStudioStore.setState({ msPerClipSecond: {} });
    useAppStore.setState({
      generatedVideos: [],
      activeVideoModelId: 'turbo',
      downloadedVideoModels: [{ id: 'turbo', name: 'Turbo', files: [{ role: 'primary', name: TURBO }] }] as never,
    });
  });

  it('is about what a clip takes on an iPhone, for a clip and for a film', () => {
    expect(minutesLeft(turbo())).toBe(2);
    const shots = [1, 2, 3, 4].map(n => ({ id: `s${n}`, prompt: '', seconds: 3 as const, revision: 0, state: 'draft' as const }));
    const film = { ...runningClipStory(turbo())!, clip: undefined, shots };
    expect(estimateFor(film, 'phone') / 60_000).toBeCloseTo(17, 0);
  });

  it('is what the last clip took here, and more for a longer one', () => {
    made('first', 300);
    expect(minutesLeft(turbo())).toBe(5);
    expect(minutesLeft(turbo({ frames: 34 }))).toBe(10);
  });

  it('goes by neither a clip that waited, nor one made elsewhere or by another model', () => {
    made('usual', 300);
    made('left the app', 3000);
    made('on the computer', 20, { provenance: { originDeviceId: 'computer' } as GeneratedVideo['provenance'] });
    made('another model', 20, { modelId: 'wan-light' });
    expect(minutesLeft(turbo())).toBe(5);
  });
});
