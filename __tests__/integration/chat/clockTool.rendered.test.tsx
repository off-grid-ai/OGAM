/**
 * A model is told the date only on a turn with tools, and the time by the clock tool, which stays off until someone turns
 * it on. A chat that asks for the time gets it all the same: without it models made one up (iPhone, 2 Jan 2027). Sent with every question, both came back in answers nobody asked them in. On by default, the clock brought
 * the set-up tools into every plain question on a small model, and one answer stuck on them (emulator, Qwen 3.5 0.8B,
 * 1 Jan 2027). Real: the chat and Tools
 * screens, the stores and their saved state, generationService, the tool loop and its tools, the engine services and the
 * OGAI-E SDK. Faked: the native engines and the device storage.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { launchGeneration } from '../../harness/generationDevice';

jest.unmock('@react-navigation/native');

const STORE = 'local-llm-app-storage';
const CLOCK = 'get_current_datetime';
const DATE = /current date is/;

type Sent = { role: string; content: unknown };
type Request = { messages?: Sent[]; tools?: { function: { name: string } }[] };
const words = (message: Sent | undefined): string =>
  typeof message?.content === 'string' ? message.content
    : ((message?.content ?? []) as { text?: string }[]).map(part => part.text ?? '').join('');

const openChat = (more: Partial<Parameters<typeof setupChatScreen>[0]> = {}) =>
  setupChatScreen({
    ...more,
    navigation: 'real', engine: 'llama', platform: 'android',
    modelName: 'Qwen 3.5 0.8B', modelFileName: 'Qwen3.5-0.8B-Q4_0.gguf',
  });
type Harness = Awaited<ReturnType<typeof openChat>>;
const requests = (h: Harness) => h.boundary.llama!.calls.completion.map(([params]) => params as Request).filter(r => r.messages);
const askedFor = (h: Harness, question: string) => requests(h).filter(r => words(r.messages!.at(-1)) === question);
const offered = (request: Request) => (request.tools ?? []).map(tool => tool.function.name);
const appStore = () => require('../../../src/stores/appStore');
const tools = (): string[] => appStore().useAppStore.getState().settings.enabledTools;

/** The app opened again on what it saved, `edit` being what an older version would have saved. */
async function openAgain(h: Harness, edit?: (settings: any) => void) {
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await appStore().waitForAppStateSaved();
  if (edit) {
    const saved = JSON.parse(await AsyncStorage.getItem(STORE));
    edit(saved.state.settings);
    await AsyncStorage.setItem(STORE, JSON.stringify(saved));
  }
  await h.rtl.act(async () => { await appStore().useAppStore.persist.rehydrate(); });
}

describe('the clock', () => {
  it('stays off on a new install: a plain question to a small model carries no tools, no date, and only the words asked', async () => {
    const h = await openChat();
    h.render();
    expect(tools()).toEqual(['web_search', 'read_url', 'search_knowledge_base']);
    await h.send('How long is a marathon?', { text: 'About 42 km.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('About 42 km.')).not.toBeNull(), { timeout: 8000 });
    const [first] = askedFor(h, 'How long is a marathon?');
    expect(offered(first)).toEqual([]);
    expect(JSON.stringify(first.messages)).not.toMatch(DATE);
    expect(JSON.stringify(first.messages)).not.toContain('Make good use of the tools');
  }, 60_000);

  it('switched off, it still answers a question for the time, stays for the follow-up, and its switch stays off', async () => {
    const h = await openChat();
    h.render();
    await h.send('Hello', { text: 'Hi.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Hi.')).not.toBeNull(), { timeout: 8000 });
    expect(offered(askedFor(h, 'Hello')[0])).toEqual([]);
    // The app reads the clock before the model starts: left to call it, small models named an older time instead.
    await h.send('What time is it?', { text: 'It is late.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });
    expect(words(requests(h).at(-1)!.messages!.at(-1))).toContain('Current date and time:');
    await h.send('And in Tokyo?', { text: 'Later still.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Later still.')).not.toBeNull(), { timeout: 8000 });
    expect(offered(askedFor(h, 'And in Tokyo?')[0])).toContain(CLOCK);
    expect(tools()).not.toContain(CLOCK);
  }, 60_000);

  it('another place has its own clock, read before the model starts: one place, then two', async () => {
    const h = await openChat();
    h.render();
    await h.send('What time is it in Tokyo?', { text: 'It is late.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });
    const read = () => requests(h).at(-1)!.messages!.filter(m => m.role === 'tool').map(words);
    expect(askedFor(h, 'What time is it in Tokyo?')).toEqual([]); // the model never saw it without the time
    expect(read()).toEqual([expect.stringMatching(/^Current date and time in Asia\/Tokyo: .*Japan Standard Time$/)]);
    await h.send('What time is it in London and Mumbai?', { text: 'Early and noon.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Early and noon.')).not.toBeNull(), { timeout: 8000 });
    expect(read().slice(-2)).toEqual([expect.stringContaining('in Europe/London: '), expect.stringMatching(/in Asia\/Kolkata: .*India Standard Time/)]);
  }, 60_000);

  it('a model that cannot call it is told it has no clock, and only in a chat that asks', async () => {
    const h = await openChat({ deferInitialLoad: true });
    const { initLlama } = h.boundary.llama!.module;
    const open = initLlama.getMockImplementation()!;
    initLlama.mockImplementation(async (params: unknown) => {
      const context = await open(params);
      return { ...context, model: { ...context.model, chatTemplates: { jinja: { defaultCaps: { toolCalls: false }, toolUse: false } } } };
    });
    h.render();
    await h.send('Hello', { text: 'Hi.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Hi.')).not.toBeNull(), { timeout: 8000 });
    expect(JSON.stringify(askedFor(h, 'Hello')[0].messages)).not.toContain('no clock');
    await h.send('What time is it?', { text: 'I do not know.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('I do not know.')).not.toBeNull(), { timeout: 8000 });
    const [asked] = askedFor(h, 'What time is it?');
    expect(offered(asked)).toEqual([]);
    expect(JSON.stringify(asked.messages)).toContain('no clock');
    expect(JSON.stringify(asked.messages)).not.toMatch(DATE);
  }, 60_000);

  it('an older install keeps the tools it had', async () => {
    const h = await openChat();
    h.render();
    await openAgain(h, settings => { settings.enabledTools = ['web_search', 'search_knowledge_base']; });
    expect(tools()).toEqual(['web_search', 'search_knowledge_base']);
  }, 60_000);

  it('turned on, a small model answers from it', async () => {
    const h = await openChat();
    h.render();
    h.rtl.act(() => appStore().useAppStore.getState().updateSettings({ enabledTools: [...tools(), CLOCK] }));
    h.boundary.llama!.scriptCompletions([{ text: '', toolCalls: [{ id: 'call-1', type: 'function', function: { name: CLOCK, arguments: '{"timezone":"Asia/Tokyo"}' } }] as never }, { text: 'It is late.' }]);
    // A place with several times is the model's to ask for: no clock is read to it first.
    await h.tapSend('What time is it in the US?');
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });
    const [first] = askedFor(h, 'What time is it in the US?');
    expect(offered(first)).toContain(CLOCK);
    expect(words(first.messages![0])).toMatch(/Make good use of the tools[^]*current date is/);
    expect(words(requests(h).at(-1)!.messages!.at(-1))).toContain('Japan');
    expect(JSON.stringify(require('../../../src/stores').useChatStore.getState().conversations)).not.toMatch(DATE);
  }, 60_000);

  it('adds nothing for a LiteRT model in a chat with no system prompt', async () => {
    const device = await launchGeneration({ engine: 'litert' });
    device.boundary.litert.scriptTurn({ content: 'It is late.' });
    await device.generationService.generateResponse(device.conversationId, device.ask('What time is it?').filter(m => m.role !== 'system'));
    expect(device.boundary.litert.calls.sent.at(-1)![0]).toBe('What time is it?');
    expect(String(device.boundary.litert.calls.resetConversation.at(-1)![0])).not.toMatch(DATE);
  });
});
