/**
 * Model setup, once skipped, is not where the app opens again.
 *
 * SPEC (OGAM): I skip model setup because I chat through my computer, or only make pictures and clips. When
 * the app is closed, or the phone ends it in the middle of a clip, it opens on Home next time: my chats and
 * the Retry for that clip are there. It used to open on setup on every launch until a chat model was here.
 * Someone who has not left setup yet still comes back to it.
 *
 * Real: the App, its navigation, the stores and what they save. Device boundary only.
 */
import { launchApp, passOnboarding, restoreBuildFlavor, type AnalyticsApp } from '../../harness/analyticsApp';

let app: AnalyticsApp;
afterEach(() => {
  app.view.unmount();
  restoreBuildFlavor();
});

const PHONE = { release: false, noChatModel: true };

it('opens on Home after I skipped setup, with no chat model on the phone', async () => {
  app = await launchApp(PHONE);
  await passOnboarding(app, false);
  app.view.unmount();

  app = await launchApp({ ...PHONE, relaunch: true });
  await app.view.findByTestId('home-screen');
  expect(app.view.queryByTestId('auto-setup-skip')).toBeNull();
}, 90_000);

it('comes back to setup when the app was closed before I left it', async () => {
  app = await launchApp(PHONE);
  app.rtl.fireEvent.press(await app.view.findByTestId('onboarding-next'));
  app.rtl.fireEvent.press(await app.view.findByTestId('onboarding-picks-skip'));
  await app.view.findByTestId('auto-setup-skip', {}, { timeout: 10_000 });
  app.view.unmount();

  app = await launchApp({ ...PHONE, relaunch: true });
  await app.view.findByTestId('auto-setup-skip', {}, { timeout: 10_000 });
}, 90_000);
