import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useReducedMotion as usePhoneReducedMotionAtStart } from 'react-native-reanimated';
import { useAppStore } from '../stores/appStore';

/** The phone's reduce-motion setting, once it has been read or has changed while the app is open. */
let phoneReducesMotion: boolean | null = null;
const readers = new Set<() => void>();

function heard(reduced: boolean): void {
  if (phoneReducesMotion === reduced) return;
  phoneReducesMotion = reduced;
  readers.forEach(read => read());
}

let listening = false;
function subscribe(read: () => void): () => void {
  readers.add(read);
  if (!listening) {
    listening = true;
    AccessibilityInfo.addEventListener('reduceMotionChanged', heard);
  }
  return () => { readers.delete(read); };
}

/**
 * Whether the app should hold still: the person's choice in Settings > UI, or the phone's
 * reduce-motion setting until they pick. Reanimated's own hook only knows the phone, as it was when
 * the app started, so screens use this one.
 */
export function useReducedMotion(): boolean {
  const atStart = usePhoneReducedMotionAtStart();
  const changed = useSyncExternalStore(subscribe, () => phoneReducesMotion);
  const picked = useAppStore(s => s.animations);
  return picked === null ? changed ?? atStart : !picked;
}

/** Whether a press should hold still: Touch animations are off in Settings > UI, or everything holds still. */
export function useStillTouch(): boolean {
  const reducedMotion = useReducedMotion();
  const touchAnimations = useAppStore(s => s.touchAnimations);
  return reducedMotion || !touchAnimations;
}
