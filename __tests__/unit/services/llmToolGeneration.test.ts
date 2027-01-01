/** What the app reads of a model's tool call: its arguments. */
import { parseToolCall } from '../../../src/services/llmToolGeneration';

const call = (args?: unknown) => ({ id: 'c1', type: 'function', function: { name: 'calculator', arguments: args } });

describe('parseToolCall', () => {
  it.each([
    ['a JSON text', '{"expression":"6*7"}', { expression: '6*7' }],
    ['an object', { expression: '3*3' }, { expression: '3*3' }],
    // Device 2026-07-15: curly quotes made the arguments {}, and the model repeated the same call in a loop.
    ['a JSON text with curly quotes', '{“expression”:“7 * 7”}', { expression: '7 * 7' }],
    ['an empty text', '', {}],
  ])('reads arguments sent as %s', (_how, sent, read) => {
    expect(parseToolCall(call(sent))).toEqual({ id: 'c1', name: 'calculator', arguments: read });
  });

  it.each([['broken JSON', '{"expression":'], ['a list', '[1,2]']])('says arguments sent as %s cannot be read', (_how, sent) => {
    expect(parseToolCall(call(sent))).toEqual({ id: 'c1', name: 'calculator', arguments: {}, argumentsError: expect.any(String) });
  });

  it('a call with no function is a call to nothing, not a crash', () => {
    expect(parseToolCall({ id: 'c2' })).toEqual({ id: 'c2', name: '', arguments: {} });
  });
});
