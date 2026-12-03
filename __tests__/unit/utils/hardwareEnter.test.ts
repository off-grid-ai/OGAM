import { NativeModules } from 'react-native';
import { hardwareEnterSends, insertedLineBreak, lastEnter } from '../../../src/utils/hardwareEnter';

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

describe('hardwareEnterSends', () => {
  it('sends on a hardware Enter', () => {
    expect(hardwareEnterSends({ hardware: true, shift: false })).toBe(true);
  });

  it('adds a line on a hardware Shift+Enter', () => {
    expect(hardwareEnterSends({ hardware: true, shift: true })).toBe(false);
  });

  it('adds a line on the on-screen return key', () => {
    expect(hardwareEnterSends({ hardware: false, shift: false })).toBe(false);
  });
});

describe('lastEnter', () => {
  const native = NativeModules as { HardwareKeyboardModule?: { lastEnter?: () => Promise<unknown> } };
  const original = native.HardwareKeyboardModule;
  afterEach(() => {
    native.HardwareKeyboardModule = original;
  });

  it('passes on what the platform reports', async () => {
    native.HardwareKeyboardModule = { lastEnter: async () => ({ hardware: true, shift: true }) };
    await expect(lastEnter()).resolves.toEqual({ hardware: true, shift: true });
  });

  it('counts as the on-screen key when the platform has no answer', async () => {
    native.HardwareKeyboardModule = undefined;
    await expect(lastEnter()).resolves.toEqual({ hardware: false, shift: false });
  });

  it('counts as the on-screen key when the platform call fails', async () => {
    native.HardwareKeyboardModule = { lastEnter: async () => { throw new Error('gone'); } };
    await expect(lastEnter()).resolves.toEqual({ hardware: false, shift: false });
  });
});
