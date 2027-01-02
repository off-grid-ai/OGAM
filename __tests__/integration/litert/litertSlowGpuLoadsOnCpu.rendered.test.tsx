/**
 * RENDERED — a model the graphics chip can't start in time starts on the processor on the next try.
 *
 * DEVICE GROUND TRUTH (OnePlus Nord 5, 2 Jan 2027): Qwen3.5-2B_int8.litertlm, a file made for the processor, never
 * finished loading on the graphics chip. Every try stopped at 90 s and the chat was left with no model.
 *
 * Real: the chat screen, the turn path, activeModelService and its loaders, liteRTService, OGAI-E's loader, the stores.
 * Faked: the LiteRT native module, the disk, RAM, and the clock for the 90 s limit only.
 */
import { setupChatScreen, renderedThread } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

it('answers on the processor after the graphics chip ran out of time, and a new build tries the graphics chip again', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android', deferInitialLoad: true });
  const { litert } = h.boundary;
  const chips = () => litert.calls.loadModel.map(args => args[1]);
  h.render();
  const view = h.view!;

  // The graphics chip is still busy when the limit passes, and lets go later.
  let letGo: () => void = () => {};
  const native = litert.module.loadModel.getMockImplementation()!;
  litert.module.loadModel.mockImplementationOnce((...args: unknown[]) => {
    litert.calls.loadModel.push(args);
    return new Promise(resolve => { letGo = () => resolve({ backend: args[1], maxNumTokens: 4096, vision: false, audio: false }); });
  });
  const realTimeout = global.setTimeout;
  const clock = jest.spyOn(global, 'setTimeout').mockImplementation(((job: () => void, ms?: number) => realTimeout(job, ms === 90_000 ? 50 : ms)) as typeof setTimeout);
  litert.scriptTurn({ content: 'Paris.' });
  await h.tapSend('What is the capital of France?');
  await h.rtl.waitFor(() => expect(view.queryByText(/did not load in 90 seconds/)).not.toBeNull(), { timeout: 20000 });
  clock.mockRestore();
  expect(chips()).toEqual(['gpu']);
  await h.rtl.act(async () => letGo());

  const { activeModelService } = require('../../../src/services/activeModelService');
  const { useAppStore } = require('../../../src/stores/appStore');
  const id = useAppStore.getState().downloadedModels[0].id;
  litert.module.loadModel.mockImplementation(native);
  await h.rtl.act(async () => { await activeModelService.loadTextModel(id); });
  expect(chips()).toEqual(['gpu', 'cpu']);
  // The person's own setting is theirs.
  expect(useAppStore.getState().settings.liteRTBackend).toBe('gpu');

  litert.scriptTurn({ content: 'Paris.' });
  await h.tapSend('And now?');
  await h.rtl.waitFor(() => expect(renderedThread(view).some(line => line.startsWith('assistant:') && line.includes('Paris.'))).toBe(true), { timeout: 20000 });

  await h.rtl.act(async () => { await activeModelService.unloadTextModel(); });
  const info = require('react-native-device-info');
  info.getBuildNumber.mockReturnValue('999999');
  await h.rtl.act(async () => { await activeModelService.loadTextModel(id); });
  expect(chips()).toEqual(['gpu', 'cpu', 'gpu']);
}, 60000);
