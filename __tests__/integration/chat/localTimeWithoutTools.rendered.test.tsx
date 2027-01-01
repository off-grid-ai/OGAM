/**
 * A model is told the time whether or not the turn has any tools.
 *
 * A small model gets the web tools only when a question needs them, so "What time is it?" goes with none, and the answer
 * was "I don't have access to your local time" (emulator, Qwen 3.5 0.8B, 1 Jan 2027). Real: the chat screen, generationService, the tool
 * loop, the engine services and the OGAI-E SDK. Faked: the native engines.
 */
import { asked } from '../../harness/sentQuestion';
import { setupChatScreen } from '../../harness/chatHarness';
import { launchGeneration } from '../../harness/generationDevice';

jest.unmock('@react-navigation/native');

type Sent = { role: string; content: unknown };
const NOTE = /Local time|current date is/;
const words = (message: Sent | undefined): string =>
  typeof message?.content === 'string' ? message.content
    : ((message?.content ?? []) as { text?: string }[]).map(part => part.text ?? '').join('');

const openChat = (nextMessageSuggestions = false) =>
  setupChatScreen({
    navigation: 'real', engine: 'llama', platform: 'android',
    modelName: 'Qwen 3.5 0.8B', modelFileName: 'Qwen3.5-0.8B-Q4_0.gguf', nextMessageSuggestions,
  });
type Harness = Awaited<ReturnType<typeof openChat>>;
const requests = (h: Harness) =>
  h.boundary.llama!.calls.completion.map(([params]) => params as { messages?: Sent[]; tools?: unknown[] }).filter(r => r.messages);
/** The requests whose last word is this question, each sent with its time. */
const askedFor = (h: Harness, question: string) => requests(h).filter(r => asked(words(r.messages!.at(-1))) === question);

describe('the time, on a turn with no tools', () => {
  it.each([['the default tools', undefined], ['every tool off', [] as string[]]])('reaches a small model with %s', async (_name, enabledTools) => {
    const h = await openChat();
    if (enabledTools) require('../../../src/stores').useAppStore.getState().updateSettings({ enabledTools });
    h.render();
    await h.send('What time is it?', { text: 'It is late.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('It is late.')).not.toBeNull(), { timeout: 8000 });

    const [first] = askedFor(h, 'What time is it?');
    expect(first.tools ?? []).toEqual([]);
    expect(words(first.messages![0])).toContain('The current date is ');

    await h.send('And now?', { text: 'Later still.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Later still.')).not.toBeNull(), { timeout: 8000 });
    const [second] = askedFor(h, 'And now?');
    // What the model read before is sent again unchanged, so the phone does not read it twice.
    // Tools this question brings back come after it.
    expect(words(second.messages![0]).startsWith(words(first.messages![0]))).toBe(true);
    expect(second.messages!.slice(1, first.messages!.length)).toEqual(first.messages!.slice(1));
    // None of it is shown to the person, or saved with the chat.
    expect(h.view!.queryByText(/Local time/)).toBeNull();
    expect(JSON.stringify(require('../../../src/stores').useChatStore.getState().conversations)).not.toMatch(NOTE);
  }, 60_000);

  it('stays out of a request the app makes for itself', async () => {
    const h = await openChat(true);
    h.render();
    await h.send('What time is it?', { text: 'It is late.' });
    await h.rtl.waitFor(() => expect(requests(h).length).toBeGreaterThan(1), { timeout: 15000 });
    expect(JSON.stringify(requests(h).at(-1)!.messages)).not.toMatch(NOTE);
  }, 60_000);

  it('reaches a LiteRT model, in a chat with no system prompt too', async () => {
    const device = await launchGeneration({ engine: 'litert' });
    device.boundary.litert.scriptTurn({ content: 'It is late.' });
    await device.generationService.generateResponse(device.conversationId, device.ask('What time is it?').filter(m => m.role !== 'system'));
    expect(asked(device.boundary.litert.calls.sent.at(-1)![0])).toBe('What time is it?');
    expect(String(device.boundary.litert.calls.resetConversation.at(-1)![0])).toContain('The current date is ');
    expect(device.answers().at(-1)!.content).toBe('It is late.');
  });
});
