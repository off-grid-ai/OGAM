/**
 * Extend on this phone, with its own video engine.
 *
 * SPEC (OGAM user's view): the next clip looks like the clip it carries on: the same size, shape and
 * smoothness, and as clean as a new clip, because it is made with the settings a new clip gets. When the
 * graphics chip stops part way through, the video's page says so in plain words with Try again, nothing is saved,
 * and Try again makes the clip.
 *
 * The real App runs. Device boundaries only: the phone's video engine and film composer, the llama.rn
 * engine, the disk, the RAM sensor and Desktop's gateway at `fetch`.
 */
jest.unmock('@react-navigation/native');

import { closeStudioApp, launchStudioApp, makeClipInChat, type StudioApp } from '../../harness/videoStudioApp';

afterEach(() => closeStudioApp(), 90_000);

const CLIP = 'a red fox trotting through fresh snow';
const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
const APPLE = 'Discarded (victim of GPU error/recovery) (00000005:kIOGPUCommandBufferCallbackErrorInnocentVictim)';

/** A clip in a chat, of this size, and the phone's own model that starts from a picture. */
async function clipOnPhone(size: { width: number; height: number }): Promise<StudioApp> {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  await makeClipInChat(app, CLIP);
  const { CATALOG, videoPackForPhone } = require('@offgrid/models');
  const { useAppStore } = require('../../../src/stores');
  const { videoModelDirectory } = require('../../../src/services/videoModelFiles');
  // What a finished download leaves on the phone: every file of the pack, and its record.
  const turbo = videoPackForPhone(CATALOG.find((model: { id: string }) => model.id === TURBO));
  for (const file of turbo.files) app.boundary.fs!.seedFile(`${videoModelDirectory(TURBO)}/${file.name}`, file.sizeBytes);
  app.rtl.act(() => {
    const { downloadedVideoModels, generatedVideos } = useAppStore.getState();
    useAppStore.setState({
      downloadedVideoModels: [...downloadedVideoModels, turbo],
      generatedVideos: generatedVideos.map((video: object) => ({ ...video, ...size })),
    });
  });
  return app;
}

async function extend({ view, rtl }: StudioApp): Promise<void> {
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  rtl.fireEvent.press(await view.findByTestId('extend-go', {}, { timeout: 10_000 }));
}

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
  await extend(app);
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
  await extend(app);
  // Its card in the chat says it could not finish; a tap opens the video's page, with why and Try again.
  const card = await rtl.waitFor(() => rtl.within(view.getByTestId('film-card')).getByLabelText(/Could not finish$/), { timeout: 20_000 });
  rtl.fireEvent.press(card);
  await rtl.waitFor(() => expect(view.getByTestId('making-stage')).toHaveTextContent(PLAIN), { timeout: 10_000 });
  expect(view.queryByText(/kIOGPU/)).toBeNull();
  expect(app.phone!.films).toHaveLength(0);
  const saved = await require('@react-native-async-storage/async-storage').getItem('offgrid.video.active-job.v1');
  expect(saved).not.toContain('kIOGPU');
  // The system's own text is for the log.
  expect(logged.mock.calls.some(call => call.some(part => String(part).includes(APPLE)))).toBe(true);

  rtl.fireEvent.press(view.getByTestId('making-retry'));
  await rtl.waitFor(() => expect(app.phone!.films).toHaveLength(1), { timeout: 20_000 });
}, 90_000);
