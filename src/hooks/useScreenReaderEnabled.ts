import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** Is a screen reader (TalkBack, VoiceOver) on? Follows it being switched on or off while the app is open. */
export function useScreenReaderEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then(value => {
        if (mounted) setEnabled(value);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setEnabled);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  return enabled;
}
