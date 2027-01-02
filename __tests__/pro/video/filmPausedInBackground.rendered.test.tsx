/**
 * An Extend or a story carries on when the person comes back to the app.
 *
 * SPEC (OGAM user's view): on my iPhone I extend a clip, or make a story, and switch to another app while it is
 * being made. iOS stops the clip. When I come back the card shows it is being made, never "Stopped", and the video
 * ends up on the card; a story goes on to its next shot. A chat reply being written when I come back is finished first. If I stop it while I am away it stays stopped. If iOS
 * closed the app meanwhile, opening it again carries on with the same clip: it is made once.
 *
 * The real App runs. Device boundaries only: the phone's video engine and film composer, the llama.rn engine, the
 * disk, the RAM sensor, the OS app state and Desktop's gateway at `fetch`.
 */
jest.unmock('@react-navigation/native');

import { PICTURE_START_MODEL as PHONE_MODEL, clipOnPhone, closeStudioApp, extendClip, relaunchStudioApp, type StudioApp } from '../../harness/videoStudioApp';

afterEach(() => closeStudioApp(), 90_000);

const SIZE = { width: 960, height: 544 };
const iPhoneWithClip = () => clipOnPhone(SIZE, 'ios');

type Saved = { id: string; state: string; error?: string; shots: Array<{ state: string }> };
const stories = (): Saved[] => Object.values(require('../../../pro/video/studio/studioStore').useStudioStore.getState().stories);

/** The person leaves the app while a clip is being made, and iOS has stopped it. */
async function leave({ rtl, boundary }: StudioApp): Promise<void> {
  const { videoGenerationService } = require('../../../pro/video/videoGenerationService');
  await rtl.act(async () => boundary.emitAppStateChange('background'));
  await rtl.waitFor(() => expect(videoGenerationService.getState().restartedAfterBackground).toBe(true), { timeout: 10_000 });
}

/** The clip is held part way through; `clips` is how many the phone has started. */
const inFlight = ({ rtl, phone }: StudioApp, clips: number) =>
  rtl.waitFor(() => expect(phone!.startedFrom).toHaveLength(clips), { timeout: 20_000 });

it('an Extend left part way goes on when the person is back, and its video is on the card', async () => {
  const app = await iPhoneWithClip();
  const { view, rtl, boundary } = app;
  const phone = app.phone!;
  phone.hold();
  await extendClip(app);
  await inFlight(app, 1);
  await leave(app);
  expect(stories()[0]).toMatchObject({ state: 'rendering' });
  expect(rtl.within(view.getByTestId('film-card')).queryByText(/Stopped/)).toBeNull();

  phone.hold();
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  await inFlight(app, 2);
  expect(stories()[0]).toMatchObject({ state: 'rendering' });
  expect(rtl.within(view.getByTestId('film-card')).queryByText(/Stopped/)).toBeNull();

  // Away a second time: still the same clip.
  await leave(app);
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  await rtl.waitFor(() => expect(stories()[0].state).toBe('done'), { timeout: 30_000 });
  expect(phone.films).toHaveLength(1);
  expect(phone.generations.map(made => made.resume)).toEqual([undefined, true, true]);
  expect(view.queryByText(/Stopped/)).toBeNull();
}, 120_000);

it('says why when the clip fails after the person is back', async () => {
  const app = await iPhoneWithClip();
  const { view, rtl, boundary } = app;
  app.phone!.hold();
  await extendClip(app);
  await inFlight(app, 1);
  await leave(app);
  app.phone!.failNext('The video engine ran out of memory.');
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  await rtl.waitFor(() => rtl.within(view.getByTestId('film-card')).getByText(/ran out of memory/), { timeout: 20_000 });
  rtl.within(view.getByTestId('film-card')).getByTestId('clip-try-again');
}, 120_000);

it('a story of two shots left during the first goes on to the second', async () => {
  const app = await iPhoneWithClip();
  const { rtl, boundary } = app;
  const phone = app.phone!;
  const { createStory, startRender } = require('../../../pro/video/studio/filmRenderer');
  const { shot } = require('../../../pro/video/studio/storyboard');
  const { useAppStore } = require('../../../src/stores');
  phone.hold();
  await rtl.act(async () => {
    useAppStore.getState().setActiveVideoModelId(PHONE_MODEL);
    const story = await createStory({ sentence: '[test] a fox', shots: [shot('a fox runs', 3), shot('a fox sleeps', 3)] });
    await startRender(story.id, 'now', 'phone');
  });
  await inFlight(app, 1);
  await leave(app);
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  await rtl.waitFor(() => expect(stories()[0].state).toBe('done'), { timeout: 30_000 });
  // The first shot twice (it was stopped once), the second once.
  expect(phone.generations.map(made => String(made.prompt).includes('sleeps'))).toEqual([false, false, true]);
  expect(phone.films).toHaveLength(1);
  expect((phone.films[0] as { clips: unknown[] }).clips).toHaveLength(2);
}, 120_000);

it('stopped while the person is away, it stays stopped', async () => {
  const app = await iPhoneWithClip();
  const { rtl, boundary } = app;
  app.phone!.hold();
  await extendClip(app);
  await inFlight(app, 1);
  await leave(app);
  await rtl.act(async () => { await require('../../../src/bootstrap/videoSeam').videoSeam.cancel(); });
  await rtl.waitFor(() => expect(stories()[0].state).toBe('draft'));
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  await rtl.act(async () => new Promise(resolve => setTimeout(resolve, 1000)));
  expect(app.phone!.generations).toHaveLength(1);
  expect(app.phone!.films).toHaveLength(0);
  expect(stories()[0].state).toBe('draft');
}, 120_000);

describe('a chat reply is being written when the person is back', () => {
  async function backDuringReply(): Promise<StudioApp> {
    const app = await iPhoneWithClip();
    app.phone!.hold();
    await extendClip(app);
    await inFlight(app, 1);
    await leave(app);
    const { generationSession } = require('../../../src/services/generationSession');
    generationSession.begin('another-chat');
    await app.rtl.act(async () => app.boundary.emitAppStateChange('active'));
    await app.rtl.act(async () => new Promise(resolve => setTimeout(resolve, 500)));
    // The reply has the phone to itself, and the card still shows a video being made.
    expect(app.phone!.generations).toHaveLength(1);
    expect(stories()[0]).toMatchObject({ state: 'rendering' });
    return app;
  }

  it('the clip goes on by itself when the reply is done', async () => {
    const app = await backDuringReply();
    await app.rtl.act(async () => require('../../../src/services/generationSession').generationSession.end('done'));
    await app.rtl.waitFor(() => expect(stories()[0].state).toBe('done'), { timeout: 30_000 });
    expect(app.phone!.generations.map(made => made.resume)).toEqual([undefined, true]);
    expect(app.view.queryByText(/Clip paused|Stopped/)).toBeNull();
  }, 120_000);

  it('Stop ends the reply and the paused clip', async () => {
    const app = await backDuringReply();
    const { handleStopFn } = require('../../../src/screens/ChatScreen/useChatGenerationActions');
    await app.rtl.act(async () => { await handleStopFn({ isGeneratingImage: false }); });
    await app.rtl.act(async () => new Promise(resolve => setTimeout(resolve, 1000)));
    expect(app.phone!.generations).toHaveLength(1);
    expect(stories()[0].state).toBe('draft');
  }, 120_000);
});

it('closed by iOS while the person is away, it goes on at the next launch and is made once', async () => {
  const first = await iPhoneWithClip();
  first.phone!.hold();
  await extendClip(first);
  await inFlight(first, 1);
  await leave(first);
  const fs = first.boundary.fs!;
  const filesIn = async (folder: string): Promise<Array<{ path: string; size: number }>> =>
    (await Promise.all((await fs.module.readDir(folder)).map(async entry =>
      entry.isDirectory() ? filesIn(entry.path) : [{ path: entry.path, size: Number(entry.size) }]))).flat();
  const keptFiles = [...await filesIn(fs.DocumentDirectoryPath), ...await filesIn(String(fs.module.CachesDirectoryPath))];

  const app = await relaunchStudioApp({ phoneEngine: true, platform: 'ios', keptFiles });
  await app.rtl.waitFor(() => expect(stories()[0].state).toBe('done'), { timeout: 30_000 });
  // One run after the launch, and it went on with the saved clip.
  expect(app.phone!.generations.map(made => made.resume)).toEqual([true]);
  expect(app.phone!.films).toHaveLength(1);
  const { useAppStore } = require('../../../src/stores');
  const films = useAppStore.getState().generatedVideos.filter((video: { modelId: string }) => video.modelId === 'video-studio-film');
  expect(films).toHaveLength(1);
  // Nothing is left to report or to make again.
  expect(await require('@react-native-async-storage/async-storage').getItem('offgrid.video.active-job.v1')).toBeNull();
  await app.rtl.act(async () => app.boundary.emitAppStateChange('active'));
  await app.rtl.act(async () => new Promise(resolve => setTimeout(resolve, 1000)));
  expect(app.phone!.generations).toHaveLength(1);
}, 150_000);
