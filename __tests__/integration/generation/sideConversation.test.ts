/**
 * On the NPU, the next-message suggestion runs beside the chat without losing the chat's conversation.
 * On LiteRT's GPU and CPU the chat's conversation is rebuilt on its next turn, as before.
 *
 * Real: liteRTService, engines.standaloneRaw. Faked: the native module, which here keeps conversations
 * as LiteRTModule.kt does: one in use, one parked, and a message fails when there is none in use.
 */
import { launchGeneration, type GenerationDevice } from '../../harness/generationDevice';

let device: GenerationDevice;
/** Native state: what each conversation has been sent, by the system prompt it was opened with. */
let current: { system: string; sent: string[] } | null;
let parked: typeof current;
let opened: number;
let releaseSide: (() => void) | undefined;

function native() {
  const { module } = device.boundary.litert;
  module.resetConversation.mockImplementation(async (system: string) => {
    opened++;
    current = { system, sent: [] };
  });
  const send = module.sendMessage.getMockImplementation()!;
  module.sendMessage.mockImplementation(async (text: string) => {
    if (!current) throw new Error('No conversation. Call resetConversation first.');
    current.sent.push(text);
    return send(text);
  });
  module.useSideConversation = jest.fn(async (on: boolean) => {
    if (on) {
      if (!parked) { parked = current; current = null; }
    } else { current = parked; parked = null; }
    return parked !== null || current !== null;
  });
  module.unloadModel.mockImplementation(async () => { current = null; parked = null; });
}

const lite = () => device.liteRTService;
async function chatTurn(text: string): Promise<string> {
  await lite().prepareConversation('chat-1', 'You are helpful.', { history: [] });
  return lite().generateRaw(text, undefined, {});
}

async function start(backend: 'npu' | 'gpu' | 'cpu'): Promise<void> {
  current = null; parked = null; releaseSide = undefined;
  device = await launchGeneration({ engine: 'litert', load: false });
  native();
  device.boundary.litert.module.loadModel.mockResolvedValue({ backend, maxNumTokens: 4096 });
  opened = 0;
  await device.activeModelService.loadTextModel(device.modelId);
}

beforeEach(async () => {
  await start('npu');
  device.boundary.litert.scriptTurn({ content: 'ok' });
  await chatTurn('first');
  opened = 0;
});

it('the chat keeps its conversation across a suggestion: the next turn opens no new one', async () => {
  await lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    return lite().generateRaw('suggest', undefined, {});
  });
  expect(opened).toBe(1); // only the suggestion's
  await chatTurn('second');
  expect(opened).toBe(1);
  expect(current).toEqual({ system: 'You are helpful.', sent: ['first', 'second'] });
});

it('a message sent while a suggestion runs waits, and goes to the chat', async () => {
  const side = lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    await new Promise<void>(resolve => { releaseSide = resolve; });
    return 'suggestion';
  });
  while (!releaseSide) await new Promise(resolve => setImmediate(resolve));
  const turn = chatTurn('second');
  await new Promise(resolve => setImmediate(resolve));
  releaseSide();
  await side;
  await turn;
  await chatTurn('third');
  expect(current).toEqual({ system: 'You are helpful.', sent: ['first', 'second', 'third'] });
});

it('the model unloaded during a suggestion: the next turn opens a new conversation instead of failing', async () => {
  const side = lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    await new Promise<void>(resolve => { releaseSide = resolve; });
    return 'suggestion';
  });
  while (!releaseSide) await new Promise(resolve => setImmediate(resolve));
  await lite().unloadModel();
  releaseSide();
  await side;
  await device.activeModelService.loadTextModel(device.modelId);
  await expect(chatTurn('second')).resolves.toBe('ok');
  expect(current?.sent).toContain('second');
});

it('the model switched during a suggestion: the new model\'s chat keeps its conversation', async () => {
  const side = lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    await new Promise<void>(resolve => { releaseSide = resolve; });
    return 'suggestion';
  });
  while (!releaseSide) await new Promise(resolve => setImmediate(resolve));
  await lite().unloadModel();
  await device.activeModelService.loadTextModel(device.modelId);
  releaseSide();
  await side;
  await expect(chatTurn('second')).resolves.toBe('ok');
  expect(current?.sent).toEqual(['second']);
});

it('the model unloaded while a suggestion is being written: the next message is still answered', async () => {
  device.boundary.litert.scriptHang();
  const side = lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    return lite().generateRaw('suggest', undefined, {});
  }).catch(() => 'stopped');
  while (!current?.sent.includes('suggest')) await new Promise(resolve => setImmediate(resolve));
  await lite().unloadModel();
  await device.activeModelService.loadTextModel(device.modelId);
  await expect(chatTurn('second')).resolves.toBe('ok');
  await side;
}, 8000);

it.each(['gpu', 'cpu'] as const)('on the %s a suggestion opens no second conversation, and the chat is rebuilt as before', async backend => {
  await start(backend);
  device.boundary.litert.scriptTurn({ content: 'ok' });
  await chatTurn('first');
  opened = 0;
  await lite().runSide(async () => {
    await lite().prepareConversation('__standalone__', 'Suggest.', { history: [] });
    return lite().generateRaw('suggest', undefined, {});
  });
  await chatTurn('second');

  expect(device.boundary.litert.module.useSideConversation).not.toHaveBeenCalled();
  expect(opened).toBe(2); // the suggestion's, then the chat's again
  expect(current).toEqual({ system: 'You are helpful.', sent: ['second'] });
});
