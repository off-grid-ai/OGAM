import { typedText } from '../../../src/utils/typedText';

/** What iOS can leave in a field when dictation ends without words (iPhone, 2 Jan 2027). */
const LEFT = '\uFFFC';

it('has no text when nothing in it can be seen', () => {
  for (const raw of ['', '  \n', LEFT, ` ${LEFT} ${LEFT}`, '\u200B', '\uFEFF\u2060']) expect(typedText(raw)).toBe('');
});

it('keeps every word around the placeholder', () => {
  expect(typedText(`${LEFT}Hello there`)).toBe('Hello there');
  expect(typedText(`  Buy milk${LEFT} and eggs ${LEFT}`)).toBe('Buy milk and eggs');
});

it('keeps the joiners that emoji and Indian scripts are written with', () => {
  for (const raw of ['\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', '\u{1F44D}', '?', '\u0D28\u0D4D\u200D', '\u0CB0\u200D\u0CCD\u0CAF']) expect(typedText(raw)).toBe(raw);
});
