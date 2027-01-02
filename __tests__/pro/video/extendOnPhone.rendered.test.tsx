/**
 * Extend on this phone, with its own video engine.
 *
 * SPEC (OGAM user's view): the next clip looks like the clip it carries on: the same size, shape and
 * smoothness, and as clean as a new clip, because it is made with the settings a new clip gets. When the
 * graphics chip stops part way through, its card and its page say so in plain words with Try again, nothing is saved,
 * and Try again makes the clip. However often a clip is extended, its colours stay those of the first one; a scene that
 * really changes keeps its change.
 *
 * The real App runs. Device boundaries only: the phone's video engine and film composer, the llama.rn
 * engine, the disk, the RAM sensor and Desktop's gateway at `fetch`.
 */
jest.unmock('@react-navigation/native');

import { clipOnPhone, closeStudioApp, extendClip, type StudioApp } from '../../harness/videoStudioApp';

afterEach(() => closeStudioApp(), 90_000);

const APPLE = 'Discarded (victim of GPU error/recovery) (00000005:kIOGPUCommandBufferCallbackErrorInnocentVictim)';

it.each([
  ['a wide clip of this phone', { width: 960, height: 544 }, { width: 960, height: 544 }],
  ['an upright clip', { width: 544, height: 960 }, { width: 544, height: 960 }],
  ['a smaller clip this model draws well', { width: 832, height: 480 }, { width: 832, height: 480 }],
  ['a draft too small for this model', { width: 512, height: 288 }, { width: 960, height: 544 }],
  ['an upright clip too big for this phone', { width: 704, height: 1280 }, { width: 544, height: 960 }],
  ['a square clip too big for this phone', { width: 1024, height: 1024 }, { width: 704, height: 704 }],
])('Extend of %s is made and saved at the right size, with a new clip\'s settings', async (_name, source, expected) => {
  const app = await clipOnPhone(source);
  const { videoModelDefaults } = require('@offgrid/models');
  const { useAppStore } = require('../../../src/stores');
  await extendClip(app);
  const { useStudioStore } = require('../../../pro/video/studio/studioStore');
  const states = () => (Object.values(useStudioStore.getState().stories) as Array<{ state: string; error?: string }>).map(story => story.error ?? story.state);
  await app.rtl.waitFor(() => expect(states()).toContain('done'), { timeout: 30_000 });
  expect(app.phone!.films).toHaveLength(1);
  const made = app.phone!.generations.at(-1)!;
  const { frames, fps, steps, guidance } = videoModelDefaults(String(made.weight));
  expect(made).toMatchObject({ ...expected, frames, fps, steps, guidance });
  // The saved clip is that clip: not made smaller, nor smoothed to a film's rate.
  expect(app.phone!.films[0]).toMatchObject({ ...expected, fps, outputFps: fps });
  await app.rtl.waitFor(() =>
    expect(useAppStore.getState().generatedVideos.find((video: { modelId: string }) => video.modelId === 'video-studio-film')).toMatchObject({ ...expected, fps }));
}, 90_000);

it('says in plain words that the graphics chip stopped, saves nothing, and Try again makes the clip', async () => {
  const app = await clipOnPhone({ width: 960, height: 544 });
  const { view, rtl } = app;
  const logger = require('../../../src/utils/logger').default;
  const logged = jest.spyOn(logger, 'warn');
  const PLAIN = 'The graphics chip stopped part way through, so the video was not made. Try again.';
  app.phone!.failNext(`The graphics chip stopped part way through, so the video was not made. (${APPLE})`);
  await extendClip(app);
  // Its card in the chat says why, with Try again; so does the video's page, one tap in.
  const card = await rtl.waitFor(() => rtl.within(view.getByTestId('film-card')).getByText(PLAIN), { timeout: 20_000 });
  rtl.within(view.getByTestId('film-card')).getByTestId('clip-try-again');
  rtl.fireEvent.press(card);
  await rtl.waitFor(() => expect(view.getByTestId('making-stage')).toHaveTextContent(PLAIN), { timeout: 10_000 });
  view.getByTestId('making-retry');
  expect(view.queryByText(/kIOGPU/)).toBeNull();
  expect(app.phone!.films).toHaveLength(0);
  const saved = await require('@react-native-async-storage/async-storage').getItem('offgrid.video.active-job.v1');
  expect(saved).not.toContain('kIOGPU');
  // The system's own text is for the log.
  expect(logged.mock.calls.some(call => call.some(part => String(part).includes(APPLE)))).toBe(true);

  rtl.fireEvent.press(view.getByTestId('making-retry'));
  await rtl.waitFor(() => expect(app.phone!.films).toHaveLength(1), { timeout: 20_000 });
}, 90_000);

it('Try again on the card in the chat makes the clip', async () => {
  const app = await clipOnPhone({ width: 960, height: 544 });
  const { view, rtl } = app;
  app.phone!.failNext('The video engine ran out of memory.');
  await extendClip(app);
  const card = () => rtl.within(view.getByTestId('film-card'));
  await rtl.waitFor(() => card().getByText(/ran out of memory/), { timeout: 20_000 });
  rtl.fireEvent.press(card().getByTestId('clip-try-again'));
  await rtl.waitFor(() => expect(app.phone!.films).toHaveLength(1), { timeout: 20_000 });
  expect(view.queryByTestId('clip-try-again')).toBeNull();
}, 90_000);

it('every Extend, and a story made from one, is told what the clip shows, not its cut-off name', async () => {
  const app = await clipOnPhone({ width: 960, height: 544 });
  const { useAppStore } = require('../../../src/stores');
  const { nextClip } = require('../../../pro/video/ui/studio/ClipChips');
  const { clipText } = require('../../../pro/video/studio/clipText');
  const { createStory } = require('../../../pro/video/studio/filmRenderer');
  const films = () => useAppStore.getState().generatedVideos.filter((video: { modelId: string }) => video.modelId === 'video-studio-film');
  await extendClip(app);
  await app.rtl.waitFor(() => expect(films()).toHaveLength(1), { timeout: 30_000 });
  await app.rtl.act(async () => { await nextClip(films()[0], 'continue', films()[0].conversationId, 'The fox stops.'); });
  await app.rtl.waitFor(() => expect(films()).toHaveLength(2), { timeout: 30_000 });
  const second = films().find((film: { prompt: string }) => / · 3$/.test(film.prompt));
  expect(app.phone!.generations.at(-1)!.prompt).toContain('a red fox trotting through fresh snow The fox stops.');
  expect(clipText(second)).toBe('a red fox trotting through fresh snow The fox stops.');
  const story = await createStory({ sentence: clipText(second), openingClips: [second], shots: [] });
  expect(story.shots[0].prompt).toBe('a red fox trotting through fresh snow The fox stops.');
}, 120_000);

describe('an Extend refused for want of memory', () => {
  // A OnePlus showed a small square with its words cut off and only Try again (2 Jan 2027).
  const GB = 1024 ** 3;
  async function refused(mine?: object) {
    const app = await clipOnPhone({ width: 960, height: 544 });
    const { useAppStore } = require('../../../src/stores');
    const weight = useAppStore.getState().downloadedVideoModels.flatMap((model: { files: Array<{ role: string; name: string }> }) => model.files)
      .filter((file: { role: string; name: string }) => file.role === 'primary' && /turbo/i.test(file.name))[0].name;
    if (mine) app.rtl.act(() => useAppStore.getState().updateSettings({ videoParams: { [weight]: mine } }));
    app.boundary.setRam({ platform: 'android', totalBytes: 12 * GB, availBytes: 2 * GB });
    await extendClip(app);
    const card = () => app.rtl.within(app.view.getByTestId('film-card'));
    const words = await app.rtl.waitFor(() => card().getByText(/needs about [\d.]+ GB/), { timeout: 20_000 });
    expect(app.phone!.generations).toHaveLength(0);
    return { app, card, words, weight, settings: () => useAppStore.getState().settings.videoParams };
  }

  it('says all of it, and Run anyway makes the clip', async () => {
    const { app, card, words } = await refused();
    expect(words.props.numberOfLines).toBeUndefined();
    card().getByTestId('clip-try-again');
    expect(card().queryByTestId('clip-recommended')).toBeNull(); // these are the recommended settings
    app.rtl.fireEvent.press(card().getByTestId('clip-run-anyway'));
    await app.rtl.waitFor(() => expect(app.phone!.films).toHaveLength(1), { timeout: 20_000 });
    expect(app.phone!.generations).toHaveLength(1);
  }, 90_000);

  it('asked for with larger settings of their own, offers the recommended ones and makes it with those', async () => {
    const { app, card, weight, settings } = await refused({ frames: 49 });
    app.boundary.setRam({ platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB });
    app.rtl.fireEvent.press(card().getByTestId('clip-recommended'));
    await app.rtl.waitFor(() => expect(app.phone!.films).toHaveLength(1), { timeout: 20_000 });
    expect(app.phone!.generations[0].frames).toBeLessThan(49);
    expect(settings()).not.toHaveProperty([weight]);
  }, 90_000);
});

describe('colours over several Extends', () => {
  const FIRST = { y: 150, u: 120, v: 135, sat: 20, spread: 50 };
  const films = () => require('../../../src/stores').useAppStore.getState().generatedVideos.filter((video: { modelId: string }) => video.modelId === 'video-studio-film');

  const colourOf = (app: StudioApp, film: number): number[] => (app.phone!.films[film] as { clips: Array<{ colour?: number[] }> }).clips[0].colour!;
  /** A colour through the clip's matrix: what the last frame shows. */
  const paint = (m: number[], [r, g, b]: number[]) => [0, 4, 8].map(row => Math.round(m[row] * r + m[row + 1] * g + m[row + 2] * b + m[row + 3]));

  it('matches every Extend to the first clip, not to the clip before', async () => {
    const app = await clipOnPhone({ width: 960, height: 544 });
    app.phone!.colourAt = (_path, fraction) => (fraction === 0 ? FIRST : { ...FIRST, sat: 25, u: 118, v: 136.75 });
    await extendClip(app);
    await app.rtl.waitFor(() => expect(films()).toHaveLength(1), { timeout: 30_000 });
    // 0.8 of the strength: a grey stays as it is, a colour goes a fifth of the way to grey.
    expect(paint(colourOf(app, 0), [100, 100, 100])).toEqual([100, 100, 100]);
    expect(paint(colourOf(app, 0), [200, 100, 100])).toEqual([186, 106, 106]);
    expect(films()[0].chainColours).toEqual(FIRST);

    // The second starts twice as strong as the first clip was. The first clip is still the measure.
    app.phone!.colourAt = () => ({ ...FIRST, sat: 40, u: 128, v: 128 });
    const { nextClip } = require('../../../pro/video/ui/studio/ClipChips');
    await app.rtl.act(async () => { await nextClip(films()[0], 'continue', films()[0].conversationId); });
    await app.rtl.waitFor(() => expect(films()).toHaveLength(2), { timeout: 30_000 });
    expect(paint(colourOf(app, 1), [200, 100, 100])).toEqual([165, 115, 115]);
  }, 120_000);

  it('leaves a scene that turned to night as it was made', async () => {
    const app = await clipOnPhone({ width: 960, height: 544 });
    app.phone!.colourAt = (_path, fraction) => (fraction === 0 ? FIRST : { y: 30, u: 140, v: 122, sat: 12, spread: 20 });
    await extendClip(app);
    await app.rtl.waitFor(() => expect(films()).toHaveLength(1), { timeout: 30_000 });
    for (const colour of [[30, 30, 30], [90, 20, 60]]) expect(paint(colourOf(app, 0), colour)).toEqual(colour);
  }, 90_000);
});
