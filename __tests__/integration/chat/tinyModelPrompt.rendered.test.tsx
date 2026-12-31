/**
 * What a tiny local model is told before it answers. Sent our full instructions, Qwen 3.5 0.8B answered with them:
 * "Write a short, kind thank-you note" got "I can't create images or videos" (OnePlus Nord 5, 30 Dec 2026).
 *
 * Real ChatScreen, send path and stores. Faked at the device line: the llama.rn / LiteRT engine.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { APP_CONFIG } from '../../../src/constants';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;
type Engine = 'llama' | 'litert';

/** Sends a message and returns the instructions the engine was given with it. */
async function toldWith(h: Harness, engine: Engine, question: string, reply: string): Promise<string> {
  const before = h.boundary.llama?.calls.completion.length ?? 0;
  await h.send(question, engine === 'llama' ? { text: reply } : { content: reply });
  await h.rtl.waitFor(() => expect(h.view!.queryByText(reply)).not.toBeNull(), { timeout: 8000 });
  return engine === 'llama'
    ? JSON.stringify((h.boundary.llama!.calls.completion.slice(before)[0]![0] as any).messages.filter((m: any) => m.role === 'system'))
    : String(h.boundary.litert.calls.resetConversation.at(-1)![0]);
}

const start = async (engine: Engine, modelFileName: string, systemPrompt?: string) => {
  const h = await setupChatScreen({ navigation: 'real', engine, modelFileName });
  if (systemPrompt) h.useAppStore.getState().updateSettings({ systemPrompt });
  h.render();
  return h;
};
const FULL = 'runs entirely on this phone';
const MEDIA = /can't make pictures/;

describe('the instructions a tiny local model gets', () => {
  it.each([
    ['llama', 'Qwen3.5-0.8B-Q4_K_M.gguf'],
    ['litert', 'Gemma3-1B-IT_multi-prefill-seq_q4_ekv1280.litertlm'],
  ] as const)('on %s: one short line, and the line on pictures only once one is asked for', async (engine, file) => {
    const h = await start(engine, file);

    const note = await toldWith(h, engine, 'Write a short, kind thank-you note', 'Thank you so much.');
    expect(note).toContain(APP_CONFIG.tinyModelSystemPrompt);
    expect(note).not.toContain(FULL);
    expect(note).not.toMatch(MEDIA);

    expect(await toldWith(h, engine, 'Draw me a picture of a cat', 'Turn on Image for that.')).toMatch(MEDIA);
    expect(await toldWith(h, engine, 'Thanks, never mind', 'No problem.')).toMatch(MEDIA);
  }, 60000);

  it('keeps the instructions the person wrote', async () => {
    const h = await start('llama', 'Qwen3.5-0.8B-Q4_K_M.gguf', 'Always answer like a pirate.');
    const told = await toldWith(h, 'llama', 'hello', 'Ahoy.');
    expect(told).toContain('Always answer like a pirate.');
    expect(told).not.toContain(APP_CONFIG.tinyModelSystemPrompt);
  }, 60000);

  it('a larger model still gets everything', async () => {
    const h = await start('llama', 'Llama-3.2-3B-Instruct-Q4_0.gguf');
    const told = await toldWith(h, 'llama', 'hello', 'Hi there.');
    expect(told).toContain(FULL);
    expect(told).toMatch(MEDIA);
  }, 60000);
});
