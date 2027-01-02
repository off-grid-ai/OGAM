/** U+FFFC: what iOS holds dictated words' place with. Dictation that ends without words can leave it in the field. */
const DICTATION_PLACEHOLDER = /\uFFFC/g;
/** A letter, a digit, a sign or an emoji: not a space, and not a character that draws nothing by itself. */
const VISIBLE = /[^\s\p{Cf}]/u;

/**
 * What a person typed or dictated, as it is sent: without the placeholder and the spaces around it, and '' when
 * nothing in it can be seen. A box has text when this is not ''. The field itself keeps what iOS put there: changing
 * it while someone dictates ends the dictation.
 */
export function typedText(raw: string): string {
  const text = raw.replace(DICTATION_PLACEHOLDER, '').trim();
  return VISIBLE.test(text) ? text : '';
}
