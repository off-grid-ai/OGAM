/**
 * What the card of a clip typed in a chat says while the clip is made: the stage, the place and the time left,
 * as for an Extend. From the clip's own job, with no copy saved.
 */
import { runningClipStory } from '../../../pro/video/studio/filmRenderer';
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
