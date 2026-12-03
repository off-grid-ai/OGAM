import { insertedLineBreak } from '../../../src/utils/hardwareEnter';

describe('insertedLineBreak', () => {
  it('sees one line break typed at the end', () => {
    expect(insertedLineBreak('hello', 'hello\n')).toBe(true);
  });

  it('sees one line break typed in the middle', () => {
    expect(insertedLineBreak('hello world', 'hello\n world')).toBe(true);
  });

  it('sees one line break typed into an empty field', () => {
    expect(insertedLineBreak('', '\n')).toBe(true);
  });

  it('ignores an ordinary letter', () => {
    expect(insertedLineBreak('hello', 'hellos')).toBe(false);
  });

  it('ignores pasted text that holds a line break', () => {
    expect(insertedLineBreak('hello', 'hello\nthere')).toBe(false);
  });

  it('ignores a deleted line break', () => {
    expect(insertedLineBreak('a\nb', 'ab')).toBe(false);
  });

  it('ignores a line break that replaces a selection', () => {
    expect(insertedLineBreak('hello world', 'hello\nworld')).toBe(false);
  });
});
