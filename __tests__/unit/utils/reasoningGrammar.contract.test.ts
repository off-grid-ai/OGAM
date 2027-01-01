import {
  REASONING_DELIMITERS,
  parseThinkingContent,
} from '@offgrid/core/utils/messageContent';
import { THINKING_MARKS } from '@ogai/react-native';

/**
 * Contract: what counts as thinking in a saved chat (REASONING_DELIMITERS) is what OGAI-E reads in a live
 * reply (THINKING_MARKS), so a mark added to one and not the other fails here.
 */
describe('reasoning grammar — saved chats and live replies agree', () => {
  const REASONING = 'the private reasoning';
  const ANSWER = 'the visible answer';

  it.each(REASONING_DELIMITERS)(
    'complete-string parseThinkingContent splits format opened by %j',
    ({ open, close }) => {
      const raw = `${open}${REASONING}${close}${ANSWER}`;
      const parsed = parseThinkingContent(raw);
      expect(parsed.thinking).toBe(REASONING);
      expect(parsed.response).toBe(ANSWER);
      expect(parsed.isThinkingComplete).toBe(true);
      // The answer never carries the opener/closer markup.
      expect(parsed.response).not.toContain(open.trim());
      expect(parsed.response).not.toContain(close.trim());
    },
  );

  it('knows the marks OGAI-E reads in a reply as it arrives', () => {
    expect(REASONING_DELIMITERS).toEqual(THINKING_MARKS);
  });
});
