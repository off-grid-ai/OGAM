/**
 * A failed picture reports why it failed.
 *
 * SPEC: when the image engine rejects with a code (SERVER_CRASHED, IMAGE_FAILED…), the turn's
 * generation_finished carries that code. Until this, the failure reached analytics as the message string
 * the card shows, so about 1,000 people's failed pictures in 30 days all read "error" (PostHog,
 * 2026-12-20) and the cause could not be told apart.
 *
 * The REAL ChatScreen, imageGenerationService and analytics, with consent given; only the native
 * diffusion module is faked, rejecting as React Native delivers a native reject. PostHog is the real
 * client against a fake endpoint.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { installPostHogEndpoint, type PostHogEndpoint } from '../../harness/postHogEndpoint';

jest.unmock('@react-navigation/native');

const nativeReject = (code: string, message: string) => Object.assign(new Error(message), { code });

let endpoint: PostHogEndpoint | null = null;
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  endpoint?.restore();
  endpoint = null;
  stop = null;
});

async function chatWithImageModeAndAnalytics() {
  (global as unknown as { __DEV__: boolean }).__DEV__ = false;
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
  endpoint = installPostHogEndpoint();
  const analytics = require('../../../src/services/analytics/analytics');
  const { featureSnapshot } = require('../../../src/services/analytics/featureSnapshot');
  stop = analytics.startAnalytics(featureSnapshot);
  await analytics.setAnalyticsConsent({ usage: true }, 'settings');
  h.render();
  await h.placeImageModel({ backend: 'mnn' });
  await h.cycleImageMode();
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
  return { h, analytics };
}

async function finishedEvent(h: Awaited<ReturnType<typeof setupChatScreen>>) {
  h.boundary.emitAppStateChange('background');
  await h.rtl.waitFor(() => { expect(endpoint!.named('generation_finished').length).toBeGreaterThan(0); });
  return endpoint!.named('generation_finished').map(event => event.properties).find(p => p.modality === 'image');
}

it('an engine that crashes while drawing reports its code, not "error"', async () => {
  const { h } = await chatWithImageModeAndAnalytics();
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(
    nativeReject('SERVER_CRASHED', 'The image server stopped while drawing.'),
  );

  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();
  expect(await h.view!.findByText("Image model: Couldn't make the image")).toBeTruthy();

  expect(await finishedEvent(h)).toMatchObject({ modality: 'image', outcome: 'failed', error_code: 'SERVER_CRASHED' });
});

it('a model that cannot load reports the load code', async () => {
  const { h } = await chatWithImageModeAndAnalytics();
  h.boundary.diffusion.module.loadModel.mockRejectedValueOnce(nativeReject('SERVER_FAILED', 'Server failed to start'));

  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();
  expect(await h.view!.findByText(/The model didn't load/)).toBeTruthy();

  expect(await finishedEvent(h)).toMatchObject({ modality: 'image', outcome: 'failed', error_code: 'SERVER_FAILED' });
});
