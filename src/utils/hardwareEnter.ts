import { Keyboard } from 'react-native';

/** Taller than the iPad shortcut bar a hardware keyboard leaves on screen; any real on-screen keyboard is taller. */
const SOFT_KEYBOARD_MIN_HEIGHT = 120;

/** True when `next` is `prev` with exactly one line break typed into it, anywhere. */
export function insertedLineBreak(prev: string, next: string): boolean {
  if (next.length !== prev.length + 1) return false;
  let i = 0;
  while (i < prev.length && prev[i] === next[i]) i += 1;
  return next[i] === '\n' && next.slice(i + 1) === prev.slice(i);
}

/** No on-screen keyboard is up: keys come from a hardware keyboard (Samsung DeX, an iPad keyboard, a Bluetooth one). */
export function onHardwareKeyboard(): boolean {
  if (!Keyboard.isVisible()) return true;
  return (Keyboard.metrics()?.height ?? 0) < SOFT_KEYBOARD_MIN_HEIGHT;
}

/**
 * Enter on a hardware keyboard sends, as on a computer. On the on-screen keyboard, return still adds
 * a line: nothing a phone could do before is lost.
 */
export function isHardwareEnter(prev: string, next: string): boolean {
  return insertedLineBreak(prev, next) && onHardwareKeyboard();
}
