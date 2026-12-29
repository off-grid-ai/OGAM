/**
 * A clip stopped because the app left the screen is paused, not failed, and starts again on return.
 *
 * SPEC (OGAM user's view): on my iPhone I ask a chat for a clip and, while it is being made, I switch
 * to another app (or a call comes in). iOS gives an iPhone app no GPU in the background, so the clip
 * stops. I am not shown an error. When I open Off Grid AI again, the same clip starts again with the
 * same prompt and settings, and I am told it was paused while the app was in the background. While
 * it renders I am told to keep the app open, with the time left. If I stop it while it is paused, or
 * delete its chat, it does not start again when I come back, and the step it had reached (which holds
 * my prompt) is not kept on the phone.
 *
 * The real App runs. Device boundaries only: the llama.rn engine, the disk, the RAM sensor, the
 * native background downloads, the OS app state and the phone's video engine (nativeVideoEngine).
 */
jest.unmock('@react-navigation/native');

import { openMediaSheet } from '../../harness/mediaSheet';
import { GB } from '../../harness/nativeBoundary';
import { launchApp, passOnboarding, restoreBuildFlavor, type AnalyticsApp } from '../../harness/analyticsApp';
import { installNativeVideoEngine, phoneDownloads, type NativeVideoEngine } from '../../harness/nativeVideoEngine';

const MODEL = { id: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged', name: 'Wan 2.1 (1.3B), FP16', files: 3 };
const PROMPT = 'a windmill in a field';

let app: AnalyticsApp | undefined;

afterEach(() => {
  if (app) require('../../../pro/video/studio/filmRenderer').stopAllRenders();
  app?.view.unmount();
  app?.endpoint.restore();
  app = undefined;
  restoreBuildFlavor();
});

/** A video model downloaded and picked, a new chat in video mode, the clip sent and held mid-way. */
async function clipInFlight(): Promise<{ app: AnalyticsApp; engine: NativeVideoEngine }> {
  let engine!: NativeVideoEngine;
  const launched = await launchApp({ release: false, download: true, beforeApp: boundary => {
    boundary.setRam({ platform: 'ios', totalBytes: 12 * GB, availBytes: 5.9 * GB });
    engine = installNativeVideoEngine(boundary);
  } });
  app = launched;
  await passOnboarding(launched, false);
  await require('../../harness/proHarness').installPro();
  const { view, rtl } = launched;
  const downloads = phoneDownloads(launched.boundary, rtl.act);
  rtl.fireEvent.press(await view.findByTestId('models-tab'));
  rtl.fireEvent.press(await view.findByTestId('video-models-tab'));
  await view.findByText(MODEL.name, {}, { timeout: 10_000 });
  rtl.fireEvent.press(view.getByLabelText(`Download ${MODEL.name}`));
  let finished = 0;
  await rtl.waitFor(async () => {
    finished += await downloads.finishRunning();
    expect(finished).toBe(MODEL.files);
  }, { timeout: 15_000 });
  await rtl.waitFor(() => expect(view.getAllByLabelText(/^Delete /).length).toBeGreaterThan(0), { timeout: 10_000 });
  rtl.fireEvent.press(await view.findByTestId('home-tab'));
  rtl.fireEvent.press(await view.findByTestId('models-summary'));
  rtl.fireEvent.press(await view.findByTestId('models-row-video'));
  rtl.fireEvent.press(await view.findByTestId(`video-model-row-${MODEL.id}`, {}, { timeout: 5000 }));
  rtl.fireEvent.press(await view.findByTestId('new-chat-button', {}, { timeout: 5000 }));
  await view.findByTestId('chat-input');
  rtl.fireEvent.press(view.getByTestId('quick-settings-button'));
  rtl.fireEvent.press(await view.findByTestId('quick-video-mode'));
  engine.hold();
  rtl.fireEvent.changeText(view.getByTestId('chat-input'), PROMPT);
  rtl.fireEvent.press(view.getByTestId('send-button'));
  await openMediaSheet(view, rtl);
  await view.findByTestId('video-progress', {}, { timeout: 15_000 });
  return { app: launched, engine };
}

it('a clip stopped in the background shows no error and goes on from its last finished step on return', async () => {
  const { app: { view, rtl, boundary }, engine } = await clipInFlight();
  expect(engine.generations).toHaveLength(1);
  // Told before, not after: while it renders, keep the app open, with the time left.
  expect(await view.findByTestId('video-keep-open')).toHaveTextContent(/^Keep the app open · (less than a minute|about \d+ min) left$/);

  await rtl.act(async () => boundary.emitAppStateChange('background'));

  // Away from the app: no error anywhere, nothing made yet.
  await rtl.waitFor(() => expect(view.queryByTestId('video-progress')).toBeNull());
  expect(view.queryByText(/Generation Error|failed|WORK FAILED/i)).toBeNull();
  expect(view.queryByTestId('chat-clip-card')).toBeNull();

  engine.hold();
  await rtl.act(async () => boundary.emitAppStateChange('active'));

  // Back: the same clip goes on from the step it had finished, and says so.
  await openMediaSheet(view, rtl);
  expect(await view.findByTestId('video-restarted-after-background', {}, { timeout: 10_000 })).toHaveTextContent(
    'Clip paused while the app was in the background. It went on from step 1 when you came back.',
  );
  await rtl.act(async () => engine.release());
  await view.findByTestId('chat-clip-card', {}, { timeout: 15_000 });
  expect(engine.generations).toHaveLength(2);
  // A new clip starts clean; only the clip that was stopped goes on from its saved step.
  expect(engine.generations[0].resume).toBeUndefined();
  expect(engine.generations[1].resume).toBe(true);
  expect(engine.generations[1].seed).toBe(engine.generations[0].seed);
  expect(engine.generations[1].prompt).toBe(engine.generations[0].prompt);
  expect(engine.generations[1].steps).toBe(engine.generations[0].steps);
  expect(engine.generations[1].width).toBe(engine.generations[0].width);
  expect(view.queryByText(/Generation Error|failed/i)).toBeNull();
  expect(view.queryByTestId('video-restarted-after-background')).toBeNull();
}, 90_000);

it('a clip goes on when the person is back before the engine has finished stopping', async () => {
  const { app: { view, rtl, boundary }, engine } = await clipInFlight();
  engine.stopSlowly();

  // A glance at another app: away and back while the engine is still ending its step.
  await rtl.act(async () => boundary.emitAppStateChange('background'));
  await rtl.act(async () => boundary.emitAppStateChange('active'));
  expect(engine.generations).toHaveLength(1);
  engine.hold();
  // The stopped clip's memory comes back a moment after its engine has ended (iPhone 17 Pro Max).
  boundary.setRam({ platform: 'ios', totalBytes: 12 * GB, availBytes: 2.6 * GB });
  await rtl.act(async () => engine.finishStopping());
  await rtl.act(async () => new Promise(resolve => setTimeout(resolve, 600)));
  boundary.setRam({ platform: 'ios', totalBytes: 12 * GB, availBytes: 5.9 * GB });

  // No further app change comes, and the clip goes on from its step all the same.
  await rtl.waitFor(() => expect(view.getByTestId('video-restarted-after-background')).toHaveTextContent(/It went on from step 1/), { timeout: 10_000 });
  await rtl.act(async () => engine.release());
  await view.findByTestId('chat-clip-card', {}, { timeout: 15_000 });
  expect(engine.generations).toHaveLength(2);
  expect(engine.generations[1].resume).toBe(true);
  expect(view.queryByText(/Generation Error|failed|Clip paused|Not enough memory/i)).toBeNull();
}, 90_000);

const savedStep = (boundary: AnalyticsApp['boundary']) =>
  boundary.fs!.exists(`${boundary.fs!.module.CachesDirectoryPath}/video-checkpoint/latent.bin`);

it('a clip stopped while it is paused does not start again on return, and its saved step is removed', async () => {
  const { app: { view, rtl, boundary }, engine } = await clipInFlight();

  await rtl.act(async () => boundary.emitAppStateChange('background'));
  await rtl.waitFor(() => expect(view.queryByTestId('video-progress')).toBeNull());
  // Paused by iOS: the step it reached is kept to go on from.
  expect(await savedStep(boundary)).toBe(true);
  await rtl.act(async () => {
    await require('../../../pro/video/videoGenerationService').videoGenerationService.cancelGeneration();
  });
  await rtl.act(async () => boundary.emitAppStateChange('active'));

  expect(engine.generations).toHaveLength(1);
  expect(view.queryByTestId('video-progress')).toBeNull();
  expect(view.queryByText(/Clip paused/)).toBeNull();
  expect(await savedStep(boundary)).toBe(false);
}, 90_000);

it('deleting the chat of a paused clip drops the clip and its saved step', async () => {
  const { app: { view, rtl, boundary }, engine } = await clipInFlight();

  await rtl.act(async () => boundary.emitAppStateChange('background'));
  await rtl.waitFor(() => expect(view.queryByTestId('video-progress')).toBeNull());
  expect(await savedStep(boundary)).toBe(true);
  const { useChatStore } = require('@offgrid/core/stores');
  const chatId = require('../../../pro/video/videoGenerationService').videoGenerationService.getState().conversationId;
  expect(useChatStore.getState().conversations.some((c: { id: string }) => c.id === chatId)).toBe(true);
  await rtl.act(async () => useChatStore.getState().deleteConversation(chatId));
  await rtl.act(async () => boundary.emitAppStateChange('active'));

  expect(engine.generations).toHaveLength(1);
  await rtl.waitFor(async () => expect(await savedStep(boundary)).toBe(false));
}, 90_000);

it('a paused clip whose app iOS then closed says why it stopped', async () => {
  const { app: { view, rtl, boundary } } = await clipInFlight();
  await rtl.act(async () => boundary.emitAppStateChange('background'));
  await rtl.waitFor(() => expect(view.queryByTestId('video-progress')).toBeNull());

  // iOS closes the app while it is away; the person opens it again later.
  view.unmount();
  app!.endpoint.restore();
  let engine!: NativeVideoEngine;
  app = await launchApp({ release: false, relaunch: true, beforeApp: next => {
    next.setRam({ platform: 'ios', totalBytes: 12 * GB, availBytes: 5.9 * GB });
    engine = installNativeVideoEngine(next);
  } });
  await require('../../harness/proHarness').installPro();
  // The card is in the clip's own chat.
  app.rtl.fireEvent.press((await app.view.findAllByText(new RegExp(PROMPT), {}, { timeout: 10_000 }))[0]);

  await openMediaSheet(app.view, app.rtl);
  expect(await app.view.findByText('Clip paused', {}, { timeout: 10_000 })).toBeTruthy();
  expect(app.view.getByText('Clip paused while the app was in the background.')).toBeTruthy();
  expect(app.view.queryByText(/app closed before the clip was done/)).toBeNull();
  expect(engine.generations).toHaveLength(0);
}, 90_000);
