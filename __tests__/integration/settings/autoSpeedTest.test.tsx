/**
 * The app runs "Use fastest settings" by itself: after a chat model arrives and once after an update.
 *
 * Real: the chat, the model picker, autoSpeedTest, fastestSettings, the residency lock, the store. Faked at the
 * device line: llama.rn, the disk, the RAM sensor and the SoC (Snapdragon 8 Gen 3: CPU, NPU and GPU).
 */
import { closeApp, setupChatScreen } from '../../harness/chatHarness';
import { MB } from '../../harness/nativeBoundary';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;
const QUIET = 20;
let stop: () => void = () => undefined;

const phone = (more: Partial<Parameters<typeof setupChatScreen>[0]> = {}) => setupChatScreen({
  navigation: 'real', engine: 'llama', deferInitialLoad: true, deviceHardware: 'qcom', socModel: 'SM8650', modelFileSizeBytes: 500 * MB, ...more,
});
const start = () => { stop = require('../../../src/services/autoSpeedTest').startAutoSpeedTest(QUIET); };
const measured = (h: Harness) => h.boundary.llama!.calls.bench.map(b => b.backend);
const chip = (h: Harness) => h.useAppStore.getState().settings.inferenceBackend;
const testing = () => require('../../../src/services/autoSpeedTest').useAutoSpeedTest.getState().modelId;
const settle = (h: Harness, ms = 200) => h.rtl.act(() => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
const finished = (h: Harness) => h.rtl.waitFor(() => {
  expect(Object.keys(h.useAppStore.getState().measuredChips)).toHaveLength(1);
  expect(testing()).toBeNull();
}, { timeout: 8000 });

afterEach(() => stop());

it('measures the model already on the phone once, moves it to the fastest chip and leaves other settings alone', async () => {
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
  h.useAppStore.getState().updateSettings({ nThreads: 3, nBatch: 64, speculativeDecoding: true });
  start();
  await finished(h);
  expect(measured(h)).toEqual(['cpu', 'htp', 'opencl']);
  expect(h.useAppStore.getState().settings).toEqual(expect.objectContaining({ inferenceBackend: 'htp', nThreads: 3, nBatch: 64, speculativeDecoding: true }));
  stop();
  start();
  await settle(h);
  expect(measured(h)).toHaveLength(3);
});

it('measures a model that has just been downloaded', async () => {
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 8, opencl: 14 });
  const { downloadedModels, activeModelId } = h.useAppStore.getState();
  h.useAppStore.setState({ downloadedModels: [], activeModelId: null });
  start();
  await settle(h);
  expect(measured(h)).toEqual([]);
  h.useAppStore.getState().addDownloadedModel(downloadedModels[0]);
  h.useAppStore.getState().setActiveModelId(activeModelId);
  await finished(h);
  expect(chip(h)).toBe('opencl');
});

it.each(['opencl', 'cpu'] as const)('never changes the hardware the person picked: %s', async picked => {
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
  await require('../../../src/services/textHardware').chooseTextHardware(picked);
  start();
  await settle(h);
  expect(measured(h)).toEqual([]);
  expect(chip(h)).toBe(picked);
});

it('keeps the GPU someone was already using before this update', async () => {
  const h = await phone();
  h.useAppStore.getState().updateSettings({ inferenceBackend: 'opencl' });
  start();
  await settle(h);
  expect(measured(h)).toEqual([]);
  expect(chip(h)).toBe('opencl');
});

it('stops when a message is sent, answers it, and tries again at the next launch', async () => {
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 'hang', opencl: 14 });
  h.render();
  start();
  await h.rtl.waitFor(() => expect(measured(h)).toEqual(['cpu', 'htp']), { timeout: 8000 });
  h.boundary.llama!.scriptCompletion({ text: 'Blue whales.' });
  await h.tapSend('Name a big animal');
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/Blue whales/)).not.toBeNull(), { timeout: 8000 });
  await h.rtl.act(async () => { h.boundary.llama!.releaseBench(); });
  expect(measured(h)).toEqual(['cpu', 'htp']);
  expect(chip(h)).toBe('cpu');
  expect(h.useAppStore.getState().measuringBackend).toBeNull();
  stop();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
  start();
  await finished(h);
  expect(chip(h)).toBe('htp');
});

it('hands the phone over only after a model that is still loading has been let go', async () => {
  const h = await phone();
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  const llama = h.boundary.llama!.module;
  const load = llama.initLlama.getMockImplementation()!;
  const order: string[] = [];
  let land: () => void = () => undefined;
  llama.initLlama.mockImplementationOnce(async (params: unknown) => {
    const context = await load(params);
    const release = context.release;
    context.release = async () => { order.push('let go'); return release.call(context); };
    await new Promise<void>(resolve => { land = resolve; order.push('loading'); });
    return context;
  });
  start();
  await h.rtl.waitFor(() => expect(order).toEqual(['loading']), { timeout: 8000 });
  const next = modelResidencyManager.runExclusive('someone else', async () => { order.push('someone else'); });
  await settle(h, 50);
  expect(order).toEqual(['loading']);
  land();
  await next;
  expect(order).toEqual(['loading', 'let go', 'someone else']);
});

it('a chip the app closed on is never tried again by itself, not even after an update', async () => {
  const storageModule = require('@react-native-async-storage/async-storage');
  const storage = storageModule.default ?? storageModule;
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 7, opencl: 'hang' });
  start();
  await h.rtl.waitFor(() => expect(measured(h)).toHaveLength(3), { timeout: 8000 });
  // The system kills the app here: nothing after this moment reaches the disk.
  const onDisk = await storage.multiGet(await storage.getAllKeys());
  stop();
  await h.rtl.act(async () => { h.boundary.llama!.releaseBench(); });
  await closeApp();
  await storage.clear();
  await storage.multiSet(onDisk);

  const again = await phone({ relaunched: true });
  require('react-native-device-info').getBuildNumber.mockReturnValue('999999');
  again.boundary.llama!.scriptBench({ cpu: 9, htp: 7, opencl: 40 });
  start();
  await finished(again);
  expect(measured(again)).toEqual(['cpu', 'htp']);
  expect(chip(again)).toBe('cpu');
  expect(again.useAppStore.getState().closedAppBackends).toHaveProperty('opencl');
});

it('the model row says it is being tested, then which chip is fastest, on a line of its own', async () => {
  const h = await phone();
  h.boundary.llama!.scriptBench({ cpu: 9, htp: 'hang', opencl: 14 });
  const React = require('react');
  const { TextTab } = require('../../../src/components/ModelSelectorModal/TextTab');
  const none = () => undefined;
  const row = h.rtl.render(React.createElement(TextTab, {
    downloadedModels: h.useAppStore.getState().downloadedModels, remoteModels: [], currentModelPath: null, currentRemoteModelId: null,
    isAnyLoading: false, onSelectModel: none, onSelectRemoteModel: none, onUnloadModel: none, onAddServer: none,
  }));
  start();
  await h.rtl.waitFor(() => expect(row.queryByText('Finding the fastest way to run this on your phone')).not.toBeNull(), { timeout: 8000 });
  await h.rtl.waitFor(() => expect(measured(h)).toHaveLength(2), { timeout: 8000 });
  await h.rtl.act(async () => { h.boundary.llama!.releaseBench(); });
  await h.rtl.waitFor(() => expect(row.queryByText('Fastest: GPU')).not.toBeNull(), { timeout: 8000 });
  expect(row.queryByText(/Finding the fastest/)).toBeNull();
});
