/**
 * On the Pixel 11's NPU, the next-message suggestion runs beside the chat without losing the chat's conversation.
 * On the Pixel 10's NPU, and on LiteRT's GPU and CPU, the chat's conversation is rebuilt on its next turn, as before.
 *
 * Real: liteRTService, OGAI-E's SDK. Faked: the native module, which here keeps conversations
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
  const send = module.sendMessageWithMedia.getMockImplementation()!;
  module.sendMessageWithMedia.mockImplementation(async (text: string, images: string[], audio: string[]) => {
    if (!current) throw new Error('No conversation. Call resetConversation first.');
    current.sent.push(text);
    return send(text, images, audio);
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
let said: Array<{ role: 'user' | 'assistant'; content: string }>;
async function chatTurn(text: string): Promise<string> {
  await lite().prepareConversation('chat-1', 'You are helpful.', { history: said });
  const answer = await lite().generateRaw(text, undefined, {});
  said = [...said, { role: 'user', content: text }, { role: 'assistant', content: answer }];
  return answer;
}

const PHONES = {
  'Pixel 11 NPU': { backend: 'npu', soc: 'Tensor G6', file: 'gemma-4-E2B-it_Google_Tensor_G6' },
  'Pixel 10 NPU': { backend: 'npu', soc: 'Tensor G5', file: 'gemma-4-E2B-it_Google_Tensor_G5' },
  GPU: { backend: 'gpu', soc: null, file: 'gemma-4-E2B-it' },
  CPU: { backend: 'cpu', soc: null, file: 'gemma-4-E2B-it' },
} as const;
let modelId: string;

async function start(phone: keyof typeof PHONES): Promise<void> {
  const { backend, soc, file } = PHONES[phone];
  modelId = file;
  current = null; parked = null; releaseSide = undefined; said = [];
  device = await launchGeneration({ engine: 'litert', load: false, extraModels: [{ id: file, name: file, engine: 'litert' }] });
  native();
  device.boundary.litert.module.getNpuSupport = jest.fn(async () => ({ supported: soc !== null, soc, reason: null }));
  device.boundary.litert.module.loadModel.mockResolvedValue({ backend, maxNumTokens: 4096 });
  opened = 0;
  await device.activeModelService.loadTextModel(modelId);
}

beforeEach(async () => {
  await start('Pixel 11 NPU');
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
  await device.activeModelService.loadTextModel(modelId);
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
  await device.activeModelService.loadTextModel(modelId);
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
  await device.activeModelService.loadTextModel(modelId);
  await expect(chatTurn('second')).resolves.toBe('ok');
  await side;
}, 8000);

it.each(['Pixel 10 NPU', 'GPU', 'CPU'] as const)('on the %s a suggestion opens no second conversation, and the chat is rebuilt as before', async phone => {
  await start(phone);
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

it.each([['Pixel 11 NPU', []], ['Pixel 10 NPU', ['Hi']]] as const)('a load on the %s sends these warm-up turns: %j', async (phone, turns) => {
  await start(phone);
  expect(lite().getActiveBackend()).toBe('npu');
  expect(device.boundary.litert.calls.sent.map(args => args[0])).toEqual(turns);
});
