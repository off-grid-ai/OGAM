/**
 * A phone turned sideways is still a phone.
 *
 * SPEC (OGAM user's view): when I turn my phone to landscape, the app looks and works the way it
 * does upright: the same tabs along the bottom, and a chat that fills the screen on its own. The
 * tablet layout (the chats list kept beside the open chat) is for an iPad, a tablet or a DeX
 * window, and stays there.
 *
 * The real App on the real navigator. Device boundaries only: the llama.rn engine, the disk, the
 * RAM sensor, the PostHog endpoint, and the window size the OS reports.
 */
jest.unmock('@react-navigation/native');

import {
  launchApp,
  openNewChat,
  passOnboarding,
  restoreBuildFlavor,
  sendMessage,
  type AnalyticsApp,
} from '../../harness/analyticsApp';

type WindowSize = { width: number; height: number };

/**
 * The OS reports the window size, as it does when the device turns or a window is resized. Read from
 * the module registry the App loads from: the launch harness gives every launch a fresh one.
 */
function setWindow(size: WindowSize): void {
  const metrics = { ...size, scale: 3, fontScale: 1 };
  require('react-native').Dimensions.set({ window: metrics, screen: metrics });
}

/** A modern phone on its side (the size Android reports for a 6.7" phone in landscape). */
const PHONE_LANDSCAPE = { width: 792, height: 360 };
/** An 11" iPad on its side. */
const TABLET_LANDSCAPE = { width: 1194, height: 834 };

let app: AnalyticsApp | undefined;

afterEach(() => {
  app?.view.unmount();
  app?.endpoint.restore();
  app = undefined;
  restoreBuildFlavor();
});

/** Launch with the device held at `size`, then open a chat and send one message. */
async function chatOpenAt(size: WindowSize): Promise<AnalyticsApp> {
  app = await launchApp({ release: false, beforeApp: () => setWindow(size) });
  await passOnboarding(app, false);
  await openNewChat(app);
  await sendMessage(app, 'Plan a weekend trip', 'Here is a plan for the weekend.');
  return app;
}

it('a phone in landscape keeps the phone layout: the open chat fills the screen, no chats list beside it', async () => {
  const { view } = await chatOpenAt(PHONE_LANDSCAPE);
  expect(view.getByTestId('chat-input')).toBeTruthy();
  expect(view.queryByTestId('conversation-list')).toBeNull();
}, 60_000);

it('a tablet in landscape keeps the chats list beside the open chat', async () => {
  const { view } = await chatOpenAt(TABLET_LANDSCAPE);
  expect(view.getByTestId('chat-input')).toBeTruthy();
  expect(await view.findByTestId('conversation-list')).toBeTruthy();
}, 60_000);
