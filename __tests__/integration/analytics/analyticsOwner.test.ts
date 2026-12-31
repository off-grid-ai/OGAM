/**
 * The analytics owner over its real stores and the real SDK, with only device boundaries faked
 * (PostHog at `fetch`, the JS runtime's global error handler, device-info, the disk). Each case
 * reports a fact the way its seam does and checks what reaches PostHog — the network is the
 * terminal surface for these events (docs/ANALYTICS.md).
 */
import { GB, installNativeBoundary, requireRTL, type NativeBoundary } from '../../harness/nativeBoundary';
import { installPostHogEndpoint, type PostHogEndpoint } from '../../harness/postHogEndpoint';
import { restoreBuildFlavor } from '../../harness/analyticsApp';

type Analytics = typeof import('../../../src/services/analytics/analytics');

interface Rig {
  boundary: NativeBoundary;
  endpoint: PostHogEndpoint;
  analytics: Analytics;
  stop: () => void;
  flush: () => Promise<void>;
  errorHandler: () => (error: unknown, isFatal?: boolean) => void;
}

let rig: Rig | undefined;

afterEach(async () => {
  rig?.stop();
  await new Promise(resolve => setTimeout(resolve, 50));
  rig?.endpoint.restore();
  rig = undefined;
  restoreBuildFlavor();
});

/** The JS runtime's global error handler (Hermes ErrorUtils), which the SDK hooks for crashes. */
function installErrorUtils() {
  let handler: (error: unknown, isFatal?: boolean) => void = () => {};
  (global as unknown as { ErrorUtils: unknown }).ErrorUtils = {
    setGlobalHandler: (next: typeof handler) => {
      handler = next;
    },
    getGlobalHandler: () => handler,
  };
  return () => handler;
}

async function setup(
  consent: { usage?: boolean; crashes?: boolean } | null,
  device: { platform?: 'ios' | 'android'; deviceHardware?: string; socModel?: string } = {},
): Promise<Rig> {
  (global as unknown as { __DEV__: boolean }).__DEV__ = false;
  const boundary = installNativeBoundary({
    fs: true,
    ram: { platform: device.platform ?? 'android', totalBytes: 8 * GB, availBytes: 4 * GB },
    deviceHardware: device.deviceHardware,
    socModel: device.socModel,
  });
  const errorHandler = installErrorUtils();
  const endpoint = installPostHogEndpoint();
  // The App starts analytics only once its settings are read from disk.
  await require('../../../src/stores/appStore').useAppStore.persist.rehydrate();
  const analytics: Analytics = require('../../../src/services/analytics/analytics');
  const { featureSnapshot } = require('../../../src/services/analytics/featureSnapshot');
  const stop = analytics.startAnalytics(featureSnapshot);
  if (consent) await analytics.setAnalyticsConsent(consent, 'settings');
  const flush = async () => {
    boundary.emitAppStateChange('background');
    await new Promise(resolve => setTimeout(resolve, 30));
  };
  rig = { boundary, endpoint, analytics, stop, flush, errorHandler };
  return rig;
}

const waitFor = async (check: () => void) => {
  await requireRTL().waitFor(check);
};

it('with Crash reports only, usage events are dropped and a crash arrives scrubbed', async () => {
  const { analytics, endpoint, flush, errorHandler } = await setup({ crashes: true });
  analytics.featureUsed('tools');
  const error = new TypeError('Cannot open "/Users/me/Diary.txt": my secret words');
  error.stack = 'TypeError: Cannot open\n    at openFile (/Users/me/app/index.bundle:10:3)';
  errorHandler()(error, false);
  await flush();
  await waitFor(() => expect(endpoint.named('$exception')).toHaveLength(1));
  expect(endpoint.named('feature_used')).toEqual([]);
  expect(endpoint.named('analytics_opted_in')).toEqual([]);
  const crash = endpoint.named('$exception')[0].properties;
  const sent = JSON.stringify(crash);
  expect(sent).not.toMatch(/secret|Diary|\/Users\/me/);
  expect(crash.platform).toBe('android');
  const [exception] = crash.$exception_list as Array<{ type: string; value: string }>;
  expect(exception).toMatchObject({ type: 'TypeError', value: 'Cannot open' });
});

it('a once-per-session event used before opting in to Usage is still sent once after', async () => {
  const { analytics, endpoint, flush } = await setup({ crashes: true });
  analytics.featureUsed('notes');
  analytics.boostPromo('shown', 'home');
  await analytics.setAnalyticsConsent({ usage: true }, 'settings');
  analytics.featureUsed('notes');
  analytics.boostPromo('shown', 'home');
  await flush();
  await waitFor(() => expect(endpoint.named('boost_promo_shown')).toHaveLength(1));
  expect(endpoint.named('feature_used').map(event => event.properties.feature)).toEqual(['notes']);
  expect(endpoint.named('boost_promo_shown')[0].properties.surface).toBe('home');
});

it('turning Crash reports off keeps usage flowing on a rebuilt client with the same ID', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true, crashes: true });
  analytics.track('chat_created');
  await flush();
  await waitFor(() => expect(endpoint.named('chat_created')).toHaveLength(1));
  await analytics.setAnalyticsConsent({ crashes: false }, 'settings');
  analytics.track('project_created');
  await flush();
  await waitFor(() => expect(endpoint.named('project_created')).toHaveLength(1));
  expect(endpoint.named('project_created')[0].distinct_id).toBe(endpoint.named('chat_created')[0].distinct_id);
});

it('reports every action, flow and Pro funnel step with only the spec properties', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  analytics.featureUsed('web_search');
  analytics.documentAdded('pdf', 3 * GB);
  analytics.track('problem_reported');
  analytics.flowStep('model_transfer', 'device_picked');
  analytics.flowFinished('model_transfer', 'done');
  analytics.flowStarted('connector_add', 'opened');
  analytics.flowStep('connector_add', 'opened');
  analytics.flowStep('connector_add', 'connector_picked', { connector: 'custom' });
  analytics.flowFinished('connector_add', 'failed', Object.assign(new Error('x'), { code: 'oauth_denied' }));
  analytics.flowStarted('sync_pairing');
  analytics.flowFinished('sync_pairing', 'cancelled');
  analytics.proGateShown('sync');
  analytics.proPaywallViewed();
  analytics.proPurchased();
  analytics.proPaywallViewed();
  analytics.proPurchased();
  await flush();
  await waitFor(() => expect(endpoint.named('flow_finished')).toHaveLength(4));
  expect(endpoint.named('feature_used')[0].properties.feature).toBe('web_search');
  expect(endpoint.named('document_added')[0].properties).toMatchObject({ file_type: 'pdf', size_bucket: '2-4GB' });
  expect(endpoint.named('problem_reported')).toHaveLength(1);
  const finished = endpoint.named('flow_finished').map(e => e.properties);
  expect(finished.map(f => [f.flow, f.outcome, f.failed_step, f.error_code])).toEqual([
    ['connector_add', 'failed', 'connector_picked', 'oauth_denied'],
    ['sync_pairing', 'cancelled', undefined, undefined],
    ['pro_upgrade', 'done', undefined, undefined],
    ['pro_upgrade', 'done', undefined, undefined],
  ]);
  const steps = endpoint.named('flow_step').map(e => [e.properties.flow, e.properties.step, e.properties.feature ?? e.properties.connector]);
  expect(steps).toEqual([
    ['connector_add', 'opened', undefined],
    ['connector_add', 'connector_picked', 'custom'],
    ['pro_upgrade', 'gate_shown', 'sync'],
    ['pro_upgrade', 'paywall_viewed', undefined],
    ['pro_upgrade', 'purchased', undefined],
    ['pro_upgrade', 'paywall_viewed', undefined],
    ['pro_upgrade', 'purchased', undefined],
  ]);
});

it('downloads report start, finish speed, failure, and the image, voice and video setup funnels', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  const entry = (modelKey: string, modelType: string, downloadId: string) => ({
    modelKey, downloadId, modelId: modelType === 'image' ? 'anythingv5_cpu' : 'ggml-org/SmolVLM-GGUF',
    fileName: 'f', quantization: modelType === 'text' ? 'Q4_K_M' : '', modelType, status: 'pending',
    bytesDownloaded: 0, totalBytes: 1.5 * GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  analytics.flowStarted('image_setup', 'opened');
  useDownloadStore.getState().add(entry('image:a', 'image', 'd1'));
  useDownloadStore.getState().setCompleted('d1');
  useDownloadStore.getState().add(entry('text:b', 'text', 'd2'));
  useDownloadStore.getState().setStatus('d2', 'failed', { message: 'disk full at /data/x', code: 'disk_full' });
  useDownloadStore.getState().retryEntry('text:b', 'd3');
  useDownloadStore.getState().setStatus('d3', 'completed');
  analytics.downloadEnded('never-started', 'done');
  useDownloadStore.getState().setCompleted('unknown-id');
  analytics.flowStarted('voice_setup', 'opened');
  analytics.downloadStarted('tts:kokoro', { model: 'kokoro', modelType: 'tts' });
  analytics.downloadEnded('tts:kokoro', 'done');
  analytics.flowStarted('video_setup', 'opened');
  analytics.downloadStarted('video:wan', { model: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged', modelType: 'video' });
  analytics.downloadEnded('video:wan', 'done');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_finished')).toHaveLength(4));
  expect(endpoint.named('model_download_started')).toHaveLength(5);
  const failed = endpoint.named('model_download_failed')[0].properties;
  expect(failed).toMatchObject({ model: 'ggml-org/SmolVLM-GGUF', quant: 'Q4_K_M', size_bucket: '1-2GB', network: 'unknown', error_code: 'disk_full' });
  expect(JSON.stringify(failed)).not.toContain('/data/x');
  const done = endpoint.named('model_download_finished')[0].properties;
  expect(done.model).toBe('anythingv5_cpu');
  expect(typeof done.free_storage_gb).toBe('number');
  expect(endpoint.named('model_download_finished')[2].properties.mb_per_sec).toBeUndefined();
  const funnels = endpoint.named('flow_finished').map(e => e.properties.flow);
  expect(funnels).toEqual(['image_setup', 'voice_setup', 'video_setup']);
});

it('a chat or image download that ends by registering its model reports finished', async () => {
  // The real finish path for chat and image models: the model is registered and its row dropped,
  // never the store's completed status. No such download had ever reported finishing (PostHog
  // 2026-11-09: 0 finishes for every GGUF chat model and every image model).
  const { endpoint, flush } = await setup({ usage: true });
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  const { useAppStore } = require('../../../src/stores/appStore');
  const row = (modelKey: string, modelId: string, modelType: string, downloadId: string) => ({
    modelKey, downloadId, modelId, fileName: 'f', quantization: '', modelType, status: 'pending',
    bytesDownloaded: 0, totalBytes: 0.8 * GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  const chatKey = 'unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf';
  useDownloadStore.getState().add(row(chatKey, 'unsloth/Qwen3.5-0.8B-GGUF', 'text', 'c1'));
  useDownloadStore.getState().add(row('image:anythingv5_cpu', 'anythingv5_cpu', 'image', 'i1'));
  useDownloadStore.getState().add(row('text:cancelled', 'org/cancelled-GGUF', 'text', 'x1'));

  useAppStore.getState().addDownloadedModel({ id: chatKey, name: 'Qwen 3.5 0.8B', author: 'unsloth', filePath: '/m/q.gguf',
    fileName: 'q.gguf', fileSize: 0.8 * GB, quantization: 'Q4_K_M', downloadedAt: '2026-11-09T00:00:00Z' });
  useDownloadStore.getState().remove(chatKey);
  useAppStore.getState().addDownloadedImageModel({ id: 'anythingv5_cpu', name: 'Anything V5', description: '', modelPath: '/m/a', downloadedAt: '2026-11-09T00:00:00Z', size: 1 });
  useDownloadStore.getState().remove('image:anythingv5_cpu');
  // A row removed without its model arriving (a cancel) is not a finish.
  useDownloadStore.getState().remove('text:cancelled');

  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_finished')).toHaveLength(2));
  expect(endpoint.named('model_download_finished').map(e => e.properties.model).sort())
    .toEqual(['anythingv5_cpu', 'unsloth/Qwen3.5-0.8B-GGUF']);
});

it('a queued download that gets its native id is one start, and a retry after a failure is another', async () => {
  const { endpoint, flush } = await setup({ usage: true });
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  useDownloadStore.getState().add({
    modelKey: 'org/m-GGUF/m.gguf', downloadId: 'queued-1', modelId: 'org/m-GGUF', fileName: 'm.gguf', quantization: '',
    modelType: 'text', status: 'pending', bytesDownloaded: 0, totalBytes: GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  // The native start swaps the placeholder id for the real one: the same download.
  useDownloadStore.getState().retryEntry('org/m-GGUF/m.gguf', 'native-1');
  useDownloadStore.getState().setStatus('native-1', 'failed', { message: 'x', code: 'network_lost' });
  // The person taps retry: a new attempt.
  useDownloadStore.getState().retryEntry('org/m-GGUF/m.gguf', 'native-2');

  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_failed')).toHaveLength(1));
  expect(endpoint.named('model_download_started')).toHaveLength(2);
});

it('a cancelled download closes its attempt: downloading it again is a new start, with no finish or failure sent', async () => {
  const { endpoint, flush } = await setup({ usage: true });
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  const row = (downloadId: string) => ({
    modelKey: 'image:sd', downloadId, modelId: 'sd', fileName: 'sd.zip', quantization: '',
    modelType: 'image', status: 'running', bytesDownloaded: 0, totalBytes: GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  useDownloadStore.getState().add(row('dl-1'));
  // The person cancels: the row goes.
  useDownloadStore.getState().remove('image:sd');
  // Later they download it again.
  useDownloadStore.getState().add(row('dl-2'));

  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_started')).toHaveLength(2));
  expect(endpoint.named('model_download_finished')).toHaveLength(0);
  expect(endpoint.named('model_download_failed')).toHaveLength(0);
});

it('a download the person cancels is not a failure: no model_download_failed, and a retry is a new start', async () => {
  // 0.0.122, 2026-11-10: 44 of 171 "failed" downloads in a day were user_cancelled.
  const { endpoint, flush } = await setup({ usage: true });
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  useDownloadStore.getState().add({
    modelKey: 'org/m-GGUF/m.gguf', downloadId: 'dl-1', modelId: 'org/m-GGUF', fileName: 'm.gguf', quantization: '',
    modelType: 'text', status: 'running', bytesDownloaded: 0, totalBytes: GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  // The cancel reaches the store as the native layer reports it: a failed status with user_cancelled.
  useDownloadStore.getState().setStatus('dl-1', 'failed', { message: 'Download cancelled.', code: 'user_cancelled' });
  useDownloadStore.getState().retryEntry('org/m-GGUF/m.gguf', 'dl-2');

  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_started')).toHaveLength(2));
  expect(endpoint.named('model_download_failed')).toHaveLength(0);
});

it('reports the spec properties when the device cannot say its chip, memory or battery', async () => {
  const { analytics, endpoint, flush } = await setup(null);
  // Before opting in a download is not tracked at all, so its end later sends nothing.
  analytics.downloadStarted('text:early', { model: 'custom', modelType: 'text' });
  const DeviceInfo = require('react-native-device-info');
  DeviceInfo.getTotalMemory.mockRejectedValueOnce(new Error('unavailable'));
  DeviceInfo.getPowerState.mockRejectedValue(new Error('unavailable'));
  DeviceInfo.getHardware.mockRejectedValueOnce(new Error('unavailable'));
  await analytics.setAnalyticsConsent({ usage: true }, 'settings');
  analytics.downloadEnded('text:early', 'done');
  await expect(analytics.trackModelLoad({ model: 'custom', engine: 'llama.cpp', backend: 'cpu' }, async () => 'ok')).resolves.toBe('ok');
  analytics.generationStarted('image', { model: 'custom', engine: 'onnx', backend: 'npu' })('stopped');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('generation_finished')).toHaveLength(1));
  await waitFor(() => expect(endpoint.named('model_loaded')).toHaveLength(1));
  expect(endpoint.named('model_loaded')[0].properties.soc).toBe('unknown');
  const generation = endpoint.named('generation_finished')[0].properties;
  expect(generation).toMatchObject({ modality: 'image', outcome: 'stopped' });
  expect(generation.battery_pct).toBeUndefined();
  expect(generation.charging).toBeUndefined();
  expect(endpoint.named('model_download_finished')).toEqual([]);
  DeviceInfo.getPowerState.mockResolvedValue({ batteryLevel: 0.64, batteryState: 'unplugged', lowPowerMode: false });
});

it('a cold launch or a system dialog (inactive, then active) is not a new app open', async () => {
  const { endpoint, flush, boundary } = await setup({ usage: true });
  boundary.emitAppStateChange('inactive');
  boundary.emitAppStateChange('active');
  boundary.emitAppStateChange('inactive');
  boundary.emitAppStateChange('active');
  await flush();
  await waitFor(() => expect(endpoint.named('app_opened')).toHaveLength(1));
  boundary.emitAppStateChange('active');
  await flush();
  await waitFor(() => expect(endpoint.named('app_opened')).toHaveLength(2));
  // Short trips: the session carries on, so it has not ended yet.
  expect(endpoint.named('app_backgrounded')).toEqual([]);
});

it('sends a daily features snapshot once per day and survives unreadable storage', async () => {
  const { analytics, endpoint, flush, boundary } = await setup({ usage: true });
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  boundary.emitAppStateChange('active');
  boundary.emitAppStateChange('background');
  boundary.emitAppStateChange('active');
  analytics.trackScreen('HomeTab');
  boundary.emitAppStateChange('background');
  boundary.emitAppStateChange('background');
  boundary.emitAppStateChange('active');
  analytics.trackScreen('HomeTab');
  analytics.trackScreen(undefined);
  analytics.trackScreen('Settings');
  AsyncStorage.getItem.mockRejectedValueOnce(new Error('unreadable'));
  AsyncStorage.setItem.mockRejectedValueOnce(new Error('unwritable'));
  await AsyncStorage.removeItem('offgrid.analytics.snapshotDay');
  boundary.emitAppStateChange('background');
  boundary.emitAppStateChange('active');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('$screen')).toHaveLength(2));
  const snapshots = endpoint.named('features_snapshot');
  expect(snapshots.length).toBeGreaterThanOrEqual(1);
  expect(snapshots[0].properties).toMatchObject({ voice_input: false, image_generation: false, vision: false, web_search: true, tools: true, remote_server: false });
  const [home, settings] = endpoint.named('$screen').map(e => e.properties);
  expect(home).toMatchObject({ screen: 'home' });
  expect(home.prev_screen).toBeUndefined();
  expect(settings).toMatchObject({ screen: 'settings', prev_screen: 'home' });
  expect(typeof settings.prev_ms).toBe('number');
});

it('withdrawing Usage before anything is queued still lets a crash arrive', async () => {
  // Both were turned on in an earlier launch, so this launch queues no opt-in: the queue is empty.
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await AsyncStorage.setItem(
    'local-llm-app-storage',
    JSON.stringify({ state: { settings: { analyticsUsage: true, analyticsCrashes: true } }, version: 0 }),
  );
  const { analytics, endpoint, flush, errorHandler } = await setup(null);
  await analytics.setAnalyticsConsent({ usage: false }, 'settings');
  errorHandler()(new TypeError('Cannot read the file'), false);
  await flush();
  await waitFor(() => expect(endpoint.named('$exception')).toHaveLength(1));
  expect(endpoint.named('feature_used')).toEqual([]);
});

it('withdrawing Usage drops a queued entry that names no event, and a crash still arrives', async () => {
  // The SDK's queue from the last launch, on disk: its queue item type allows an entry with no message.
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await AsyncStorage.setItem('.posthog-rn.json', JSON.stringify({ version: 'v1', content: { queue: [{}] } }));
  const { analytics, endpoint, flush, errorHandler } = await setup({ usage: true, crashes: true });
  await analytics.setAnalyticsConsent({ usage: false }, 'settings');
  errorHandler()(new TypeError('Cannot read the file'), false);
  await flush();
  await waitFor(() => expect(endpoint.named('$exception')).toHaveLength(1));
  expect(endpoint.named('chat_created')).toEqual([]);
});

it('a corrupt unclean-exit marker from the last launch is ignored and cleared', async () => {
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await AsyncStorage.setItem('offgrid.analytics.uncleanExit', '{not json');
  const { endpoint, flush } = await setup({ usage: true, crashes: true });
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('analytics_opted_in')).toHaveLength(1));
  expect(endpoint.named('unclean_exit')).toEqual([]);
  expect(await AsyncStorage.getItem('offgrid.analytics.uncleanExit')).toBeNull();
});

it('every event says tablet, Pro and the chip as the device reports them', async () => {
  const { analytics, endpoint, flush } = await setup(null, { platform: 'ios' });
  const DeviceInfo = require('react-native-device-info');
  DeviceInfo.isTablet.mockReturnValue(true);
  const { useAppStore } = require('../../../src/stores/appStore');
  // A Pro change before opting in has no client to tell.
  useAppStore.getState().setHasRegisteredPro(true);
  await analytics.setAnalyticsConsent({ usage: true }, 'settings');
  useAppStore.getState().setHasRegisteredPro(false);
  useAppStore.getState().setHasRegisteredPro(true);
  await analytics.trackModelLoad({ model: 'custom', engine: 'llama.cpp', backend: 'gpu' }, async () => undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_loaded')).toHaveLength(1));
  DeviceInfo.isTablet.mockReturnValue(false);
  const loaded = endpoint.named('model_loaded')[0].properties;
  expect(loaded).toMatchObject({ device_class: 'tablet', pro: true, platform: 'ios' });
  expect(String(loaded.soc)).toMatch(/^A1\d/);
});

it('a Snapdragon with an NPU names its generation, and a load failure is reported and rethrown', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true }, { deviceHardware: 'qcom', socModel: 'SM8650' });
  const failure = Object.assign(new Error('out of memory at /data/x'), { code: 'oom' });
  await expect(
    analytics.trackModelLoad({ model: 'custom', engine: 'llama.cpp', backend: 'npu' }, async () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_load_failed')).toHaveLength(1));
  const failed = endpoint.named('model_load_failed')[0].properties;
  expect(failed.soc).toBe('qualcomm-8gen2');
  expect(failed.error_code).toBe('oom');
});

it('each generation ends once; voice generations finish without an unclean-exit marker', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  const text = analytics.generationStarted('text', { model: 'custom', engine: 'llama.cpp', backend: 'cpu' });
  let finishLoad: () => void = () => {};
  const load = analytics.trackModelLoad({ model: 'custom', engine: 'llama.cpp', backend: 'cpu' }, () =>
    new Promise<void>(resolve => {
      finishLoad = resolve;
    }),
  );
  // The reply ends while a newer load holds the marker: the load's marker stays.
  text('failed', { error: Object.assign(new Error('x'), { code: 'context_full' }) });
  text('done');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(JSON.parse(await AsyncStorage.getItem('offgrid.analytics.uncleanExit')).stage).toBe('load');
  finishLoad();
  await load;
  const stt = analytics.generationStarted('stt', { model: 'base.en', engine: 'whisper', backend: 'cpu' });
  expect(await AsyncStorage.getItem('offgrid.analytics.uncleanExit')).toBeNull();
  stt('done');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('generation_finished')).toHaveLength(2));
  const [first, voice] = endpoint.named('generation_finished').map(e => e.properties);
  expect(first).toMatchObject({ modality: 'text', outcome: 'failed', error_code: 'context_full' });
  expect(voice).toMatchObject({ modality: 'stt', outcome: 'done' });
  expect(voice.error_code).toBeUndefined();
});

it('time on a screen stops while the app is in the background', async () => {
  const { analytics, endpoint, flush, boundary } = await setup({ usage: true });
  boundary.emitAppStateChange('background');
  boundary.emitAppStateChange('active');
  analytics.trackScreen('HomeTab');
  boundary.emitAppStateChange('background');
  analytics.trackScreen('Chat');
  await flush();
  await waitFor(() => expect(endpoint.named('$screen')).toHaveLength(2));
  expect(endpoint.named('$screen')[1].properties).toMatchObject({ screen: 'chat', prev_screen: 'home' });
});

it('a failed model download asks someone who has not opted in, and sends nothing', async () => {
  const { endpoint, flush } = await setup(null);
  const React = require('react');
  const { render, act } = requireRTL();
  const { AnalyticsConsentPrompt } = require('../../../src/components/AnalyticsConsentPrompt');
  const prompt = render(React.createElement(AnalyticsConsentPrompt));
  expect(prompt.queryByText('Help us fix this?')).toBeNull();
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  await act(async () => {
    useDownloadStore.getState().add({
      modelKey: 'text:b', downloadId: 'd9', modelId: 'ggml-org/SmolVLM-GGUF', fileName: 'f', quantization: 'Q4_K_M',
      modelType: 'text', status: 'pending', bytesDownloaded: 0, totalBytes: GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
    });
    useDownloadStore.getState().setStatus('d9', 'failed', { message: 'network lost', code: 'network' });
  });
  expect(await prompt.findByText('Help us fix this?')).toBeTruthy();
  await flush();
  expect(endpoint.named('model_download_failed')).toHaveLength(0);
  prompt.unmount();
});

it('withdrawing Usage drops usage events still queued, and a crash still arrives on the same ID', async () => {
  const { analytics, endpoint, flush, errorHandler } = await setup({ usage: true, crashes: true });
  analytics.track('project_created');
  await flush();
  await waitFor(() => expect(endpoint.named('project_created')).toHaveLength(1));
  // Taken while Usage was on, still queued when it is turned off.
  analytics.track('chat_created');
  await analytics.setAnalyticsConsent({ usage: false }, 'settings');
  errorHandler()(new TypeError('Cannot read the file'), false);
  await flush();
  await waitFor(() => expect(endpoint.named('$exception')).toHaveLength(1));
  expect(endpoint.named('chat_created')).toEqual([]);
  expect(endpoint.named('$exception')[0].distinct_id).toBe(endpoint.named('project_created')[0].distinct_id);
});

it('onboarding picks before opting in arrive with every step when the person opts in on setup', async () => {
  const { analytics, endpoint, flush } = await setup(null);
  analytics.flowResumed('onboarding', 'groups_shown');
  analytics.flowResumed('onboarding', 'features_shown');
  analytics.flowResumed('onboarding', 'guide_shown');
  analytics.onboardingPicked({ groups: ['chat', 'images'], parts: ['chat', 'vision', 'images'] });
  analytics.flowResumed('onboarding', 'setup_shown');
  await analytics.setAnalyticsConsent({ usage: true }, 'setup');
  await flush();
  await waitFor(() => expect(endpoint.named('onboarding_picks')).toHaveLength(1));
  expect(endpoint.named('flow_started').map(e => e.properties.flow)).toEqual(['onboarding']);
  expect(endpoint.named('flow_step').map(e => e.properties.step)).toEqual([
    'groups_shown',
    'features_shown',
    'guide_shown',
    'setup_shown',
  ]);
  expect(endpoint.named('onboarding_picks')[0].properties).toMatchObject({
    groups: 'chat,images',
    features: 'chat,vision,images',
    skipped: false,
  });
});

it('a skipped onboarding is sent at once when Usage is already on, and only once', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  analytics.onboardingPicked(null);
  await analytics.setAnalyticsConsent({ crashes: true }, 'setup');
  await flush();
  await waitFor(() => expect(endpoint.named('onboarding_picks')).toHaveLength(1));
  const sent = endpoint.named('onboarding_picks')[0].properties;
  expect(sent.skipped).toBe(true);
  expect(sent.groups).toBeUndefined();
});

it('a content report is sent with analytics off, carries no file, and does not start analytics', async () => {
  const { analytics, endpoint, flush } = await setup(null);
  await analytics.contentReported({ type: 'image', reason: 'violent', prompt: 'a paper boat', model: 'sd-turbo' });
  await analytics.contentReported({ type: 'video', reason: 'other', prompt: 'a pond', model: 'wan-2.2-5b' });
  analytics.featureUsed('tools');
  await flush();

  const reports = endpoint.named('content_reported');
  expect(reports.map(report => report.properties)).toEqual([
    expect.objectContaining({ type: 'image', reason: 'violent', prompt: 'a paper boat', model: 'sd-turbo', platform: 'android' }),
    expect.objectContaining({ type: 'video', reason: 'other', prompt: 'a pond', model: 'wan-2.2-5b', platform: 'android' }),
  ]);
  expect(reports[0].properties.$process_person_profile).toBe(false);
  // Each report stands alone: no shared ID ties it to the install or to another report.
  expect(reports[0].distinct_id).not.toBe(reports[1].distinct_id);
  // Nothing else went: analytics stayed off.
  expect(endpoint.events.map(event => event.event)).toEqual(['content_reported', 'content_reported']);
});

it('a content report PostHog refuses is reported as not sent', async () => {
  const { analytics, endpoint } = await setup(null);
  const accepting = globalThis.fetch;
  globalThis.fetch = (async () => new Response('busy', { status: 503 })) as typeof fetch;
  try {
    await expect(
      analytics.contentReported({ type: 'image', reason: 'other', prompt: 'p', model: 'm' }),
    ).rejects.toThrow('content_reported not sent (503)');
  } finally {
    globalThis.fetch = accepting;
  }
  expect(endpoint.events).toEqual([]);
});

/** Every property a new event may carry. Anything else, a word of the chat above all, fails the test. */
const COMMON = ['platform', 'app_version', 'channel', 'pro', 'device_class', 'ram_gb', 'os_version', 'locale'];
const ownKeys = (event: { properties: Record<string, unknown> }) =>
  Object.keys(event.properties).filter(key => !key.startsWith('$') && !COMMON.includes(key)).sort();

it('leaving before a reply says how far it got, once, and carries only times and fixed codes', async () => {
  const { analytics, endpoint, flush, boundary } = await setup({ usage: true });
  const leave = async () => {
    await flush();
    boundary.emitAppStateChange('active');
  };
  await require('@react-native-async-storage/async-storage').removeItem('offgrid.analytics.firstMessageSent');
  const send = () => analytics.messageSent({ hasImage: false, hasDocument: false, toolsEnabled: false });
  const facts = { model: 'custom', engine: 'llama.cpp', backend: 'cpu' } as const;

  // Waiting on a chat model that is still coming down.
  analytics.downloadStarted('text:a', { model: 'custom', modelType: 'text' });
  send();
  await new Promise(resolve => setTimeout(resolve, 5));
  await leave();
  // Leaving again with nothing new asked adds nothing.
  await leave();
  // The download failed while they waited.
  send();
  analytics.downloadEnded('text:a', 'failed', { code: 'network_lost' });
  await leave();
  // The model is going into memory.
  let loaded: () => void = () => {};
  const load = analytics.trackModelLoad(facts, () => new Promise<void>(resolve => { loaded = resolve; }));
  send();
  await leave();
  loaded();
  await load;
  // The model runs, no word yet; then words are showing.
  send();
  const first = analytics.generationStarted('text', facts);
  await leave();
  first('stopped');
  send();
  const second = analytics.generationStarted('text', facts);
  analytics.replyWordsShown();
  await leave();
  second('done');
  // An answered message is not missed.
  send();
  analytics.generationStarted('text', facts)('done');
  await leave();

  await waitFor(() => expect(endpoint.named('reply_missed')).toHaveLength(5));
  const missed = endpoint.named('reply_missed');
  expect(missed.map(e => [e.properties.stage, e.properties.end, e.properties.error_code])).toEqual([
    ['model_downloading', 'left', undefined],
    ['waiting', 'blocked', 'network_lost'],
    ['model_loading', 'left', undefined],
    ['before_first_word', 'left', undefined],
    ['writing', 'left', undefined],
  ]);
  expect(missed.map(e => e.properties.first_ever)).toEqual([true, false, false, false, false]);
  const allowed = ['end', 'error_code', 'first_ever', 'stage', 'waited_ms'];
  for (const event of missed) expect(allowed).toEqual(expect.arrayContaining(ownKeys(event)));
});

it('setup ends at the first reply, not at the first message', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  analytics.flowStarted('onboarding', 'setup_shown');
  analytics.messageSent({ hasImage: false, hasDocument: false, toolsEnabled: false });
  await flush();
  expect(endpoint.named('flow_finished')).toEqual([]);
  analytics.generationStarted('text', { model: 'custom', engine: 'llama.cpp', backend: 'cpu' })('done');
  await flush();
  await waitFor(() => expect(endpoint.named('flow_finished')).toHaveLength(1));
  expect(endpoint.named('flow_finished')[0].properties).toMatchObject({ flow: 'onboarding', outcome: 'done' });
  expect(endpoint.named('flow_step').map(e => e.properties.step)).toEqual(['setup_shown', 'first_message', 'first_reply']);
});

it('the offer of a smarter model is seen once per session per moment, and every choice is counted', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  analytics.stepUp('first_answer', 'shown', 'quick');
  analytics.stepUp('first_answer', 'shown', 'quick');
  analytics.stepUp('ready', 'shown', 'quick');
  analytics.stepUp('ready', 'switch', 'quick');
  await flush();
  await waitFor(() => expect(endpoint.named('step_up')).toHaveLength(3));
  expect(endpoint.named('step_up').map(e => [e.properties.moment, e.properties.action, e.properties.from_level])).toEqual([
    ['first_answer', 'shown', 'quick'],
    ['ready', 'shown', 'quick'],
    ['ready', 'switch', 'quick'],
  ]);
  expect(ownKeys(endpoint.named('step_up')[0])).toEqual(['action', 'from_level', 'moment']);
});

it('with Anonymous stats off, none of the new events leave and no download is written down', async () => {
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  const { analytics, endpoint, flush } = await setup({ crashes: true });
  analytics.downloadStarted('text:a', { model: 'custom', modelType: 'text' });
  analytics.messageSent({ hasImage: false, hasDocument: false, toolsEnabled: false });
  analytics.messageBlocked('no_model');
  analytics.stepUp('asked', 'shown', 'quick');
  analytics.downloadDropped('text:a');
  analytics.downloadFoundFailed('text:a', 'disk_full');
  await flush();
  expect(endpoint.events.map(e => e.event)).toEqual([]);
  expect(await AsyncStorage.getItem('offgrid.analytics.openDownloads')).toBeNull();
});

it('a download open when the app closed reports its end on the next launch', async () => {
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  const row = (modelKey: string, downloadId: string, status: string) => ({
    modelKey, downloadId, modelId: modelKey, fileName: 'f', quantization: '', modelType: 'text', status,
    bytesDownloaded: 0, totalBytes: GB, combinedTotalBytes: 0, progress: 0, createdAt: 0,
  });
  const before = await setup({ usage: true });
  const firstStore = require('../../../src/stores/downloadStore').useDownloadStore;
  for (const key of ['org/arrived-GGUF', 'org/broke-GGUF', 'org/going-GGUF']) firstStore.getState().add(row(key, `n:${key}`, 'pending'));
  await waitFor(async () => expect(await AsyncStorage.getItem('offgrid.analytics.openDownloads')).toContain('going'));
  await new Promise(resolve => setTimeout(resolve, 20));
  await before.flush();
  before.stop();
  before.endpoint.restore();

  // One model arrived while the app was closed.
  await AsyncStorage.setItem('local-llm-app-storage', JSON.stringify({
    state: { settings: { analyticsUsage: true }, downloadedModels: [{ id: 'org/arrived-GGUF', name: 'a', fileSize: 1 }] }, version: 0,
  }));
  const { endpoint, flush } = await setup(null);
  // The phone says one of the other two failed.
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  useDownloadStore.getState().hydrate([
    { ...row('org/broke-GGUF', 'n2', 'failed'), errorCode: 'disk_full' },
    row('org/going-GGUF', 'n3', 'running'),
  ]);
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_failed')).toHaveLength(1));
  expect(endpoint.named('model_download_finished').map(e => [e.properties.model, e.properties.resumed])).toEqual([['org/arrived-GGUF', true]]);
  expect(endpoint.named('model_download_failed')[0].properties).toMatchObject({ model: 'org/broke-GGUF', error_code: 'disk_full', resumed: true });
  expect(endpoint.named('model_download_started')).toEqual([]);
  expect(await AsyncStorage.getItem('offgrid.analytics.openDownloads')).toContain('going');
});

describe('downloads left open when the app closed', () => {
  const facts = { model: 'custom', modelType: 'text' as const };

  /** Start these downloads, close the app, and open it again with Usage still on. */
  async function reopenWith(...keys: string[]): Promise<Rig> {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    const before = await setup({ usage: true });
    for (const key of keys) before.analytics.downloadStarted(key, facts);
    await waitFor(async () => expect(await AsyncStorage.getItem('offgrid.analytics.openDownloads')).toContain(keys[keys.length - 1]));
    await before.flush();
    before.stop();
    before.endpoint.restore();
    await AsyncStorage.setItem('local-llm-app-storage', JSON.stringify({ state: { settings: { analyticsUsage: true } }, version: 0 }));
    return setup(null);
  }

  it('one cancelled and one failed are each reported as what they were, and one that was never ours is not', async () => {
    const { analytics, endpoint, flush } = await reopenWith('text:cancelled', 'text:broke');
    // The phone names these before the last launch's downloads are read.
    analytics.downloadFoundFailed('text:cancelled', 'user_cancelled');
    analytics.downloadFoundFailed('text:stranger', 'disk_full');
    await new Promise(resolve => setTimeout(resolve, 30));
    // And this one after.
    analytics.downloadFoundFailed('text:broke', 'disk_full');
    await new Promise(resolve => setTimeout(resolve, 20));
    await flush();
    await waitFor(() => expect(endpoint.named('model_download_failed')).toHaveLength(1));
    expect(endpoint.named('model_download_failed')[0].properties).toMatchObject({ error_code: 'disk_full', resumed: true });
    expect(endpoint.named('model_download_cancelled')).toHaveLength(1);
  });

  it('one started again straight away is the new attempt, not the old one', async () => {
    const { analytics, endpoint, flush } = await reopenWith('text:again');
    analytics.downloadStarted('text:again', facts);
    await new Promise(resolve => setTimeout(resolve, 30));
    analytics.downloadEnded('text:again', 'done');
    await new Promise(resolve => setTimeout(resolve, 20));
    await flush();
    await waitFor(() => expect(endpoint.named('model_download_finished')).toHaveLength(1));
    expect(endpoint.named('model_download_started')).toHaveLength(1);
    expect(endpoint.named('model_download_finished')[0].properties.resumed).not.toBe(true);
  });
});

it('a cancelled download is its own event, never a failure', async () => {
  const { analytics, endpoint, flush } = await setup({ usage: true });
  analytics.downloadStarted('image:sd', { model: 'custom', modelType: 'image' });
  analytics.downloadDropped('image:sd');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  await waitFor(() => expect(endpoint.named('model_download_cancelled')).toHaveLength(1));
  expect(endpoint.named('model_download_failed')).toEqual([]);
});
