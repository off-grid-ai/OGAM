/**
 * A model is told the date on every turn, and the time only by asking the clock tool, which stays off until someone turns
 * it on. Written beside each question, the time came back in answers nobody asked it in. On by default, the clock brought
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

const openChat = (nextMessageSuggestions = false) =>
  setupChatScreen({
    navigation: 'real', engine: 'llama', platform: 'android',
    modelName: 'Qwen 3.5 0.8B', modelFileName: 'Qwen3.5-0.8B-Q4_0.gguf', nextMessageSuggestions,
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
  it('stays off on a new install: a plain question to a small model carries the date, no tools, and only the words asked', async () => {
    const h = await openChat();
    h.render();
    expect(tools()).toEqual(['web_search', 'read_url', 'search_knowledge_base']);
    await h.send('What time is it?', { text: 'I have no clock.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('I have no clock.')).not.toBeNull(), { timeout: 8000 });
    const [first] = askedFor(h, 'What time is it?');
    expect(offered(first)).toEqual([]);
    expect(words(first.messages![0])).toMatch(DATE);
    expect(words(first.messages![0])).not.toContain('Make good use of the tools');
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
    h.boundary.llama!.scriptCompletions([{ text: '', toolCalls: [{ id: 'call-1', type: 'function', function: { name: CLOCK, arguments: '{}' } }] as never }, { text: 'It is late.' }]);
    await h.tapSend('What time is it?');
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });
    const [first] = askedFor(h, 'What time is it?');
    expect(offered(first)).toContain(CLOCK);
    expect(words(requests(h).at(-1)!.messages!.at(-1))).toContain('Current date and time:');
    expect(JSON.stringify(require('../../../src/stores').useChatStore.getState().conversations)).not.toMatch(DATE);
  }, 60_000);

  it('leaves the date out of a request the app makes for itself', async () => {
    const h = await openChat(true);
    h.render();
    await h.send('What time is it?', { text: 'It is late.' });
    await h.rtl.waitFor(() => expect(requests(h).length).toBeGreaterThan(1), { timeout: 15000 });
    expect(JSON.stringify(requests(h).at(-1)!.messages)).not.toMatch(DATE);
  }, 60_000);

  it('a LiteRT model gets the date too, in a chat with no system prompt', async () => {
    const device = await launchGeneration({ engine: 'litert' });
    device.boundary.litert.scriptTurn({ content: 'It is late.' });
    await device.generationService.generateResponse(device.conversationId, device.ask('What time is it?').filter(m => m.role !== 'system'));
    expect(device.boundary.litert.calls.sent.at(-1)![0]).toBe('What time is it?');
    expect(String(device.boundary.litert.calls.resetConversation.at(-1)![0])).toMatch(DATE);
  });
});
