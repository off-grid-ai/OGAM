import { chatListPreviewLine } from '@offgrid/sync';
import type { Message } from '../types';

/**
 * What a user actually sees of a conversation.
 *
 * One owner, because the answer has to be the same everywhere it is asked. The chat screen asks
 * it to draw the thread; four list screens ask it to draw a preview row. When they each answered
 * for themselves, hiding a message in the chat left it quoted on the home screen as the last
 * thing said - the conversation disagreeing with its own summary.
 */

/**
 * Runtime notices another device wrote are dropped.
 *
 * "Model loaded: Qwythos 9B (3.1s)" is a fact about the machine that loaded it. Synced verbatim it
 * becomes a false statement everywhere else: a phone claiming it loaded a model it never loaded,
 * at a speed it never reached. Nothing is deleted - the notice still syncs, and the device that
 * wrote it still shows it - it is simply not repeated where it is not true.
 *
 * A device's own notices carry provenance too, once the record round-trips through sync, so the
 * presence of provenance is not the test. The origin has to be compared with this device.
 *
 * With no local device id (free builds, or before the mesh has named this device) nothing is
 * hidden: without an identity there is no way to tell whose notice it is, and showing a true
 * notice is a smaller error than hiding one.
 */
export function visibleMessages(
  messages: readonly Message[],
  localDeviceId: string | null | undefined,
): readonly Message[] {
  if (!localDeviceId) return messages;
  return messages.filter(
    message =>
      !message.isSystemInfo ||
      !message.provenance ||
      message.provenance.originDeviceId === localDeviceId,
  );
}

/** The most recent message a user would see, which is what a list row summarises. */
function lastVisibleMessage(
  messages: readonly Message[],
  localDeviceId: string | null | undefined,
): Message | undefined {
  const visible = visibleMessages(messages, localDeviceId);
  return visible[visible.length - 1];
}

/**
 * The one-line summary of a conversation for any list that shows one.
 *
 * The wording comes from the shared rule (`chatListPreviewLine`), so a conversation reads the
 * same in this app's four lists and on the Mac. Three of those lists used to build the line by
 * hand - `role === 'user' ? 'You: ' : ''` and the raw content - which meant a pasted code block
 * blew the row's height apart and a long reply was never cut, in some lists but not others.
 */
export function conversationPreviewLine(
  messages: readonly Message[],
  localDeviceId: string | null | undefined,
): string {
  const last = lastVisibleMessage(messages, localDeviceId);
  return plainMath(chatListPreviewLine(last?.role, last?.content));
}

/** LaTeX that only styles what it holds: its content is the text. */
const MATH_STYLE = /\\(?:math(?:bf|rm|it|sf|tt|bb|cal)|text(?:bf|it|rm|sf|tt)?|boldsymbol|bm|boxed|operatorname)\s*\{([^{}]*)\}/g;
const MATH_SYMBOLS: Record<string, string> = {
  times: '×', div: '÷', cdot: '·', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', to: '→', rightarrow: '→', Rightarrow: '⇒', infty: '∞', pi: 'π', ldots: '…', dots: '…', cdots: '…',
};
// After a letter, a colon or a backslash it is not maths: a path such as C:\times.
const MATH_SYMBOL = new RegExp(String.raw`(?<![A-Za-z:\\])\\(${Object.keys(MATH_SYMBOLS).join('|')})(?![A-Za-z])`, 'g');

/** The LaTeX commands a chat model writes, as the text they stand for. What is around them stays as it is. */
export function plainMathCommands(text: string): string {
  let before: string;
  let after = text;
  // From the inside out: \mathbf{\frac{1}{2}}.
  do {
    before = after;
    after = before
      .replace(MATH_STYLE, '$1')
      .replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
      .replace(/\\sqrt\{([^{}]*)\}/g, (_whole, inner: string) => (/^\w*$/.test(inner) ? `√${inner}` : `√(${inner})`));
  } while (after !== before);
  return after.replace(MATH_SYMBOL, (_whole, name: string) => MATH_SYMBOLS[name]);
}

/**
 * Maths as text: "$37 \times 43$" becomes "37 × 43" (hand test 19 saw the raw LaTeX in a project's
 * chat list). Used by the chat lists' previews and by the answer itself (MarkdownText).
 */
export function plainMath(text: string): string {
  // Only text that holds LaTeX: a price like "$5" keeps its dollar sign.
  if (!/\\[a-zA-Z()[\]]/.test(text)) return text;
  return plainMathCommands(text)
    .replace(/\\(left|right)(?![A-Za-z])/g, '')
    .replace(/\\(?:[,;:! ]|q?quad(?![A-Za-z]))/g, ' ')
    .replace(/\{,\}/g, ',')
    .replace(/\\[()[\]]/g, '')
    .replace(/\$+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
