import { NativeModules } from 'react-native';

/** True when `next` is `prev` with exactly one line break typed into it, anywhere. */
export function insertedLineBreak(prev: string, next: string): boolean {
  if (next.length !== prev.length + 1) return false;
  let i = 0;
  while (i < prev.length && prev[i] === next[i]) i += 1;
  return next[i] === '\n' && next.slice(i + 1) === prev.slice(i);
}

/**
 * A hardware keyboard is attached (Samsung DeX, an iPad keyboard, a Bluetooth one). Asked of the
 * platform, never guessed from keyboard height: a floating on-screen keyboard reports no height,
 * and its return key must still add a line. False wherever the platform cannot say.
 */
export async function hardwareKeyboardConnected(): Promise<boolean> {
  try {
    const module = NativeModules.HardwareKeyboardModule;
    return module ? Boolean(await module.isConnected()) : false;
  } catch {
    return false;
  }
}

/** Where the last Return came from: a hardware key (and whether Shift was held), or the screen. */
export interface EnterSource {
  hardware: boolean;
  shift: boolean;
}

/** A hardware Enter sends; Shift+Enter and the on-screen return key add a line. */
export function hardwareEnterSends(source: EnterSource): boolean {
  return source.hardware && !source.shift;
}

/**
 * Asks the platform about the Return that just typed a line break: Android records each Enter
 * keypress from a real keyboard, iOS reads Shift from the hardware keyboard. Counts as the
 * on-screen key wherever the platform cannot say, so a line is never lost.
 */
export async function lastEnter(): Promise<EnterSource> {
  try {
    const module = NativeModules.HardwareKeyboardModule;
    const source = module?.lastEnter ? await module.lastEnter() : null;
    return { hardware: Boolean(source?.hardware), shift: Boolean(source?.shift) };
  } catch {
    return { hardware: false, shift: false };
  }
}
