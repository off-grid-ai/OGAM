/**
 * A model is told the date on every turn, and gets the time by asking the clock tool, which is on for everyone once.
 *
 * "What time is it?" on a small model was answered "I don't have access to your local time" (emulator, Qwen 3.5 0.8B,
 * 1 Jan 2027). Written beside each question, the time came back in answers nobody asked it in. Real: the chat and Tools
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
  it('is offered to a small model on a new install, which answers from it', async () => {
    const h = await openChat();
    h.render();
    h.boundary.llama!.scriptCompletions([{ text: '', toolCalls: [{ id: 'call-1', type: 'function', function: { name: CLOCK, arguments: '{}' } }] as never }, { text: 'It is late.' }]);
    await h.tapSend('What time is it?');
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });

    const [first] = askedFor(h, 'What time is it?');
    expect(offered(first)).toEqual([CLOCK]);
    expect(words(first.messages![0])).toMatch(DATE);
    expect(words(requests(h).at(-1)!.messages!.at(-1))).toContain('Current date and time:');
    expect(JSON.stringify(require('../../../src/stores').useChatStore.getState().conversations)).not.toMatch(DATE);
  }, 60_000);

  it('goes to an install from before it was on, once: switched off, it stays off', async () => {
    const h = await openChat();
    h.render();
    await openAgain(h, settings => { delete settings.clockToolAdded; settings.enabledTools = ['web_search', 'search_knowledge_base']; });
    expect(tools()).toEqual(['web_search', 'search_knowledge_base', CLOCK]);

    h.rtl.act(() => appStore().useAppStore.getState().updateSettings({ enabledTools: tools().filter(id => id !== CLOCK) }));
    await openAgain(h);
    await openAgain(h);
    expect(tools()).toEqual(['web_search', 'search_knowledge_base']);

    await h.send('What time is it?', { text: 'I have no clock.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('I have no clock.')).not.toBeNull(), { timeout: 8000 });
    const [first] = askedFor(h, 'What time is it?');
    expect(offered(first)).toEqual([]);
    expect(words(first.messages![0])).toMatch(DATE);
  }, 60_000);

  it('stays off for someone who had switched every tool off', async () => {
    const h = await openChat();
    h.render();
    await openAgain(h, settings => { delete settings.clockToolAdded; settings.enabledTools = ['search_knowledge_base']; });
    expect(tools()).toEqual(['search_knowledge_base']);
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
