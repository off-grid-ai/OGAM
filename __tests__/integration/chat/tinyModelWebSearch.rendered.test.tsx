/**
 * A tiny local model is offered web search only when the chat needs it. Offered it always, Llama 3.2 1B
 * searched four times for "What is the capital of France?" and took 39 s (Galaxy S21 FE, 2026-12-27).
 * A small one (2B) refused to write a story with the web tools along, and wrote it without (OnePlus Nord 5, 2 Jan 2027).
 *
 * Real ChatScreen, send path, tool loop and stores. Faked at the device line: the llama.rn / LiteRT engine.
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

/** Sends a message and returns the tools the engine was given with it. */
async function toolsSentWith(h: Harness, engine: 'llama' | 'litert', question: string, reply: string): Promise<string[]> {
  const before = h.boundary.llama?.calls.completion.length ?? 0;
  await h.send(question, engine === 'llama' ? { text: reply } : { content: reply });
  await h.rtl.waitFor(() => expect(h.view!.queryByText(reply)).not.toBeNull(), { timeout: 8000 });
  const tools: any[] =
    engine === 'llama'
      ? (h.boundary.llama!.calls.completion.slice(before)[0]![0] as any).tools ?? []
      : JSON.parse(String(h.boundary.litert.calls.resetConversation.at(-1)![4] || '[]'));
  return tools.map(tool => tool?.function?.name ?? tool?.name);
}

const start = async (engine: 'llama' | 'litert', modelFileName: string) => {
  const h = await setupChatScreen({ navigation: 'real', engine, modelFileName });
  h.render();
  return h;
};

describe('web search on a tiny local model', () => {
  it.each([
    ['llama', 'Llama-3.2-1B-Instruct-Q4_0.gguf'],
    ['litert', 'Gemma3-1B-IT_multi-prefill-seq_q4_ekv1280.litertlm'],
  ] as const)('on %s, it is left out until a question needs it, then stays for the follow-up', async (engine, file) => {
    const h = await start(engine, file);

    expect(await toolsSentWith(h, engine, 'What is the capital of France?', 'Paris.')).not.toContain('web_search');
    expect(await toolsSentWith(h, engine, "What's the weather in Paris?", 'Sunny.')).toEqual(expect.arrayContaining(['web_search', 'read_url']));
    expect(await toolsSentWith(h, engine, 'How do I dress for it?', 'Lightly.')).toContain('web_search');
  }, 60000);

  it.each(['LFM3-VL-2B-Q4_K_M.gguf', 'Qwen3.5-2B-Q4_K_M.gguf'])('on %s, a story goes without it, and the news brings it', async file => {
    const h = await start('llama', file);

    expect(await toolsSentWith(h, 'llama', 'Write a long story about a fox.', 'Once upon a time.')).not.toContain('web_search');
    expect(await toolsSentWith(h, 'llama', 'What is the latest news about foxes?', 'A fox was seen.')).toEqual(expect.arrayContaining(['web_search', 'read_url']));
  }, 60000);

  it('a larger model keeps it for every question', async () => {
    const h = await start('llama', 'Llama-3.2-3B-Instruct-Q4_0.gguf');

    expect(await toolsSentWith(h, 'llama', 'What is the capital of France?', 'Paris.')).toContain('web_search');
  }, 60000);

  it('the app\'s own suggestion stays off the web on a larger model; the next question gets it back', async () => {
    const h = await start('llama', 'Llama-3.2-3B-Instruct-Q4_0.gguf');

    expect(await toolsSentWith(h, 'llama', 'Plan a relaxed weekend near the mountains', 'Friday: arrive.')).not.toContain('web_search');
    expect(await toolsSentWith(h, 'llama', 'Which trains run there on Friday?', 'The 6 pm.')).toContain('web_search');
  }, 60000);
});
