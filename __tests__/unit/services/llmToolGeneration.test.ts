/** What the app itself still reads of a local model's tool calls: their arguments, and their marks in the reply. */
import { parseToolCall, ToolCallTokenFilter } from '../../../src/services/llmToolGeneration';

const call = (args?: unknown) => ({ id: 'c1', type: 'function', function: { name: 'calculator', arguments: args } });

describe('parseToolCall', () => {
  it.each([
    ['a JSON text', '{"expression":"6*7"}', { expression: '6*7' }],
    ['an object', { expression: '3*3' }, { expression: '3*3' }],
    // Device 2026-07-15: curly quotes made the arguments {}, and the model repeated the same call in a loop.
    ['a JSON text with curly quotes', '{“expression”:“7 * 7”}', { expression: '7 * 7' }],
    ['an empty text', '', {}],
    ['broken JSON', '{"expression":', {}],
    ['a list', '[1,2]', {}],
  ])('reads arguments sent as %s', (_how, sent, read) => {
    expect(parseToolCall(call(sent))).toEqual({ id: 'c1', name: 'calculator', arguments: read });
  });

  it('a call with no function is a call to nothing, not a crash', () => {
    expect(parseToolCall({ id: 'c2' })).toEqual({ id: 'c2', name: '', arguments: {} });
  });
});

describe('ToolCallTokenFilter', () => {
  const shown = (tokens: string[]) => { const filter = new ToolCallTokenFilter(); return tokens.map(t => filter.process(t)).join(''); };

  it('hides a call written in the reply, however its marks are split', () => {
    expect(shown(['Let me look. ', '<|tool', '_call>call:', 'web_search{}<tool_', 'call|>', 'Done.'])).toBe('Let me look. Done.');
    expect(shown(['<tool_call:web_search{}</tool_call>', 'Done.'])).toBe('Done.');
  });

  it('leaves an ordinary reply alone', () => {
    expect(shown(['1 < 2 ', 'and <b>', ' too'])).toBe('1 < 2 and <b> too');
  });
});
