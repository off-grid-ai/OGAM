/**
 * A server connected, listed its models and then never answered (OGAM #173): Ollama refuses `tools` or
 * `think` for a model without them, OpenAI-style servers refuse a field they do not know. The real provider
 * and HTTP client over a server at the XMLHttpRequest boundary.
 */
import { installChatStreamServer, type ChatStreamServer } from '../../harness/chatStreamServer';

let server: ChatStreamServer;
beforeEach(() => {
  jest.resetModules();
  server = installChatStreamServer();
});
afterEach(() => server.restore());

const TOOLS = [{ type: 'function', function: { name: 'web_search', description: '', parameters: {} } }];

async function ask(endpoint: string, apiKey?: string) {
  const { createOpenAIProvider } = require('../../../src/services/providers/openAICompatibleProvider');
  const provider = createOpenAIProvider('s', endpoint, { modelId: 'gemma3', apiKey });
  const result: { content?: string; error?: string } = {};
  await provider.generate(
    [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }],
    { tools: TOOLS, temperature: 0.7, topP: 0.9, enableThinking: true },
    {
      onToken: () => {},
      onReasoning: () => {},
      onComplete: (done: { content: string }) => { result.content = done.content; },
      onError: (error: Error) => { result.error = error.message; },
    },
  );
  return result;
}

const OLLAMA_HELLO = { ndjson: [{ message: { role: 'assistant', content: 'hello' }, done: false }, { message: { content: '' }, done: true }] };

it('Ollama: a model without tools or thinking still answers, and is asked its way from then on', async () => {
  server.reply(
    { status: 400, body: '{"error":"registry.ollama.ai/library/gemma3 does not support tools"}' },
    { status: 400, body: '{"error":"\\"gemma3\\" does not support thinking"}' },
    OLLAMA_HELLO,
    OLLAMA_HELLO,
  );
  const endpoint = 'http://192.168.1.20:11434';
  expect(await ask(endpoint, 'secret')).toEqual({ content: 'hello' });
  expect(server.requests).toHaveLength(3);
  expect(server.requests[2].body).not.toHaveProperty('tools');
  expect(server.requests[2].body).not.toHaveProperty('think');
  expect(server.requests[2].headers.Authorization).toBe('Bearer secret');

  await ask(endpoint);
  expect(server.requests).toHaveLength(4);
});

it('reads an answer sent whole by a server that does not stream', async () => {
  server.reply({ status: 200, body: '{"choices":[{"message":{"role":"assistant","content":"hello"},"finish_reason":"stop"}]}' });
  expect(await ask('http://192.168.1.20:8000')).toEqual({ content: 'hello' });
});

it('still says why when the key is wrong', async () => {
  server.reply({ status: 401, body: '{"error":{"message":"Incorrect API key"}}' });
  expect(await ask('http://192.168.1.20:8000')).toEqual({ error: 'Incorrect API key' });
  expect(server.requests).toHaveLength(1);
});
