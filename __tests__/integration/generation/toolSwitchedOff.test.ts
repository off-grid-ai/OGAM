/**
 * A tool the person switched off never runs, even when the model names it.
 *
 * A model can name any tool it has heard of: one it saw earlier in the chat, or one it was trained on.
 * The turn's tool list only says what the model is offered; this checks what the app then runs.
 *
 * Real: runToolLoop, the llama and LiteRT services, the tool registry and handlers, the Pro email and
 * calendar extension, the stores. Faked: the native engines (generationDevice) and the search
 * providers at the `fetch` boundary (webSearchFake).
 */
import { launchGeneration, type GenerationDevice } from '../../harness/generationDevice';
import { installWebSearchFake, type WebSearchFake } from '../../harness/webSearchFake';

let device: GenerationDevice;
let web: WebSearchFake;

beforeEach(() => {
  web = installWebSearchFake();
});

afterEach(() => web.restore());

/** Runs one turn and returns the reply the person sees. */
async function runTurn(enabledToolIds: string[]): Promise<string> {
  const { runToolLoop } = require('../../../src/services/generationToolLoop');
  const shown: string[] = [];
  await runToolLoop({
    conversationId: device.conversationId,
    messages: device.ask('Who won the match last night?'),
    enabledToolIds,
    isAborted: () => false,
    onThinkingDone: () => {},
    onStream: (chunk: string | { content?: string }) => shown.push(typeof chunk === 'string' ? chunk : chunk.content ?? ''),
    onStreamReset: () => shown.splice(0),
    onFinalResponse: (text: string) => shown.splice(0, shown.length, text),
  });
  return shown.join('');
}

const toolResults = (name: string): string[] =>
  (device.useChatStore.getState().getConversationMessages(device.conversationId) as Array<{
    role: string; content: string; toolName?: string;
  }>).filter(m => m.role === 'tool' && m.toolName === name).map(m => m.content);

/** The model's reply names this tool, then answers once it has the tool's result. */
function modelCalls(name: string, args: Record<string, unknown>): void {
  device.boundary.llama!.scriptCompletions([
    { text: 'Let me check.', toolCalls: [{ id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] as never },
    { text: 'I could not check.' },
  ]);
}

describe('a switched-off tool', () => {
  describe('llama.cpp', () => {
    beforeEach(async () => {
      device = await launchGeneration({ engine: 'llama' });
    });

    it('web search off: nothing goes online, the model is told, and the reply still arrives', async () => {
      modelCalls('web_search', { query: 'match last night' });
      const reply = await runTurn(['calculator']);

      expect(web.asked).toEqual([]);
      expect(toolResults('web_search')).toEqual([expect.stringContaining('web_search is not available in this chat')]);
      expect(reply).toContain('I could not check.');
    });

    it('web search on: the same reply searches', async () => {
      modelCalls('web_search', { query: 'match last night' });
      await runTurn(['web_search']);

      expect(web.queries).toEqual(['match last night']);
    });

    it('reading web pages off: the page is not fetched', async () => {
      web.serve('https://example.test', 200, '<p>Private page</p>');
      modelCalls('read_url', { url: 'https://example.test/page' });
      await runTurn(['calculator']);

      expect(web.asked).toEqual([]);
      expect(toolResults('read_url')).toEqual([expect.stringContaining('read_url is not available in this chat')]);
    });

    it('a Pro email tool off: the email extension does not run it', async () => {
      const { EmailCalendarExtension } = require('@offgrid/pro/tools/EmailCalendarExtension');
      const { registerToolExtension } = require('../../../src/services/tools/extensions');
      const { useAppStore } = require('../../../src/stores');
      useAppStore.getState().updateSettings({ enabledTools: ['calculator'] });
      registerToolExtension(EmailCalendarExtension);
      const name = EmailCalendarExtension.getToolDefinitions()[0].name;
      modelCalls(name, {});
      await runTurn(['calculator']);

      expect(toolResults(name)).toEqual([expect.stringContaining(`${name} is not available in this chat`)]);
    });
  });

  it('LiteRT: web search off stays offline too', async () => {
    device = await launchGeneration({ engine: 'litert' });
    device.boundary.litert.scriptTurn({
      toolCalls: [{ name: 'web_search', arguments: { query: 'match last night' } }],
      content: 'I could not check.',
    });
    await runTurn(['calculator']);

    expect(web.asked).toEqual([]);
    expect(JSON.stringify(device.boundary.litert.module.respondToToolCall.mock.calls)).toContain('web_search is not available in this chat');
  });
});
