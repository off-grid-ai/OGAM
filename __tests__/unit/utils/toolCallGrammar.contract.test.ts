import {
  TOOL_CALL_OPENERS,
  TOOL_CALL_CLOSERS,
  stripControlTokens,
} from '@offgrid/core/utils/messageContent';
import { ToolRequestReader } from '@ogai/react-native';

/**
 * Every mark the app cleans from a saved reply is one OGAI-E's reader hides from a new one: a form only one of them
 * knew showed as text in the chat.
 */
describe('tool-call grammar — a saved reply and a new one hide the same marks', () => {
  // Every opener paired with every closer — the full matrix the grammar allows.
  const combos = TOOL_CALL_OPENERS.flatMap(open =>
    TOOL_CALL_CLOSERS.map(close => ({ open, close })),
  );

  const RESIDUAL = /<\|?tool_call[>:|]|<\/tool_call>|<tool_call\|>/;

  it.each(combos)(
    'stripControlTokens removes a block opened by %o',
    ({ open, close }) => {
      const raw = `answer before ${open}call:get_weather{"city":"NYC"}${close} answer after`;
      const stripped = stripControlTokens(raw);
      expect(stripped).not.toMatch(RESIDUAL);
      expect(stripped).toContain('answer before');
      expect(stripped).toContain('answer after');
    },
  );

  it.each(combos)(
    "OGAI-E's reader hides a block opened by %o (whole token)",
    ({ open, close }) => {
      const filter = new ToolRequestReader([]);
      const out = filter.add(`visible ${open}payload${close} tail`) + filter.end().text;
      expect(out).not.toMatch(RESIDUAL);
      expect(out).toContain('visible');
      expect(out).toContain('tail');
    },
  );

  it.each(combos)(
    "OGAI-E's reader hides a block opened by %o split char-by-char",
    ({ open, close }) => {
      const full = `visible ${open}payload${close}tail`;
      const filter = new ToolRequestReader([]);
      let out = '';
      for (const ch of full) out += filter.add(ch);
      out += filter.end().text;
      expect(out).not.toMatch(RESIDUAL);
      expect(out).toBe('visible tail');
    },
  );

  // The exact DR7 regression: the colon opener the Gemma parser accepts must not leak.
  it('strips the Gemma colon opener <tool_call: that used to leak (DR7)', () => {
    const raw = 'Sure.<tool_call:get_weather{"city":"NYC"}<tool_call|>';
    expect(stripControlTokens(raw)).toBe('Sure.');
  });

  it('strips an UNCLOSED tool-call opener at end of stored content (EOS mid-call)', () => {
    expect(
      stripControlTokens('Working on it.<tool_call:get_weather{"city":"NY'),
    ).toBe('Working on it.');
    expect(stripControlTokens('Working on it.<|tool_call>call:x{')).toBe(
      'Working on it.',
    );
  });
});
