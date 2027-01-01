/**
 * A LiteRT or MLX model that writes its tool call as text still gets it run, and answers from the result.
 *
 * Real: runToolLoop, the LiteRT service, the OGAI-E SDK, the tool registry and handlers, the stores. Faked: the native
 * engine (generationDevice) and the search providers at the `fetch` boundary (webSearchFake).
 */
import { launchGeneration, type GenerationDevice } from '../../harness/generationDevice';
import { installWebSearchFake, type WebSearchFake } from '../../harness/webSearchFake';

let device: GenerationDevice;
let web: WebSearchFake;

beforeEach(async () => {
  web = installWebSearchFake();
  device = await launchGeneration({ engine: 'litert' });
});
afterEach(() => web.restore());

const QUESTION = 'Will it rain in Pune today?';
const SEARCH = { name: 'web_search', arguments: { query: 'weather Pune today' } };
const WRITTEN = `<tool_call>${JSON.stringify(SEARCH)}</tool_call>`;

async function runTurn(): Promise<string> {
  const { runToolLoop } = require('../../../src/services/generationToolLoop');
  const shown: string[] = [];
  await runToolLoop({
    conversationId: device.conversationId,
    messages: device.ask(QUESTION),
    enabledToolIds: ['web_search'],
    isAborted: () => false,
    onThinkingDone: () => {},
    onStream: (chunk: string | { content?: string }) => shown.push(typeof chunk === 'string' ? chunk : chunk.content ?? ''),
    onStreamReset: () => shown.splice(0),
    onFinalResponse: (text: string) => shown.splice(0, shown.length, text),
  });
  return shown.join('');
}

it('runs the call, and the next turn has the question and what the tool found', async () => {
  device.boundary.litert.scriptTurns([{ content: `Let me look. ${WRITTEN}` }, { content: 'Yes, take an umbrella.' }]);

  const reply = await runTurn();

  expect(web.queries.length).toBeGreaterThan(0);
  expect(new Set(web.queries)).toEqual(new Set(['weather Pune today']));
  expect(reply).toBe('Yes, take an umbrella.');
  const next = device.boundary.litert.calls.sent.at(-1)![0];
  expect(next).toContain(QUESTION);
  expect(next).toContain('web_search: ');
  expect(device.thread().filter(m => m.role === 'tool')).toHaveLength(1);
});

it('does not run a call again that the engine already ran', async () => {
  device.boundary.litert.scriptTurns([{ toolCalls: [SEARCH], content: WRITTEN }, { content: 'Yes, take an umbrella.' }]);
  const once = async () => {
    const { length } = web.queries;
    const reply = await runTurn();
    return { reply, asked: web.queries.length - length };
  };
  const both = await once();
  expect(both.reply).toBe('Yes, take an umbrella.');
  device.boundary.litert.scriptTurns([{ toolCalls: [SEARCH], content: 'Yes.' }]);
  expect(both.asked).toBe((await once()).asked);
});
