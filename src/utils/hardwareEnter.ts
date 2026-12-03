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
