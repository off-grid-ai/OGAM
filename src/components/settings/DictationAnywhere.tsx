/**
 * Speak in any app (Android): the bubble beside your own keyboard, recommended, and the dictation
 * keyboard. Each row says whether it is on and takes you straight to the one step that turns it on.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, NativeModules, Platform, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { TouchableOpacity } from '../Touchable';
import { useTheme } from '../../theme';
import type { AlertState } from '../../utils/alertState';
import { showAlert, hideAlert } from '../../utils/alertState';

interface DictationNative {
  hasBubble(): Promise<boolean>;
  isBubbleOn(): Promise<boolean>;
  isKeyboardOn(): Promise<boolean>;
  showKeyboardPicker(): void;
  openBubbleSettings(): void;
}

const native = NativeModules.DictationKeyboard as DictationNative | undefined;

// The two Settings jumps as plain functions. Handed straight to onPress, the native methods got the
// press event as an argument; they take none, and the bridge threw "Exception in HostFunction", which
// closed the app from Model settings (0.0.136, Android 11-16).
const showKeyboardPicker = (): void => native?.showKeyboardPicker();
const openBubbleSettings = (): void => native?.openBubbleSettings();

interface RowStyles {
  toggleRow: object;
  toggleInfo: object;
  toggleLabel: object;
  toggleDesc: object;
}

/** On and off, read again each time you come back from Settings. */
function useDictationState(): { hasBubble: boolean; bubble: boolean; keyboard: boolean } {
  const [on, setOn] = useState({ hasBubble: false, bubble: false, keyboard: false });
  const read = useCallback(() => {
    if (!native) return;
    Promise.all([native.hasBubble(), native.isBubbleOn(), native.isKeyboardOn()])
      .then(([hasBubble, bubble, keyboard]) => setOn({ hasBubble, bubble, keyboard }))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    read();
    const sub = AppState.addEventListener('change', s => s === 'active' && read());
    return () => sub.remove();
  }, [read]);
  return on;
}

export function DictationAnywhere({
  styles,
  setAlert,
}: {
  styles: RowStyles;
  setAlert: (alert: AlertState) => void;
}): React.JSX.Element | null {
  const { colors } = useTheme();
  const on = useDictationState();
  if (Platform.OS !== 'android' || !native) return null;

  // What the bubble reads and does, said before Android's settings open (and Play asks for this).
  const turnOnBubble = () =>
    setAlert(
      showAlert(
        'Turn on the dictation bubble',
        'A mic sits beside your keyboard in any app. Tap it and speak, or hold it while you speak, and your words appear in the box you are typing in.\n\nIt uses Android accessibility to see that box and write into it. It reads only that box, never shows on passwords, and sends nothing anywhere else.\n\nIn the next screen, tap Off Grid AI dictation bubble and turn it on.',
        [
          { text: 'Not now', style: 'cancel', onPress: () => setAlert(hideAlert()) },
          {
            text: 'Open settings',
            style: 'primary',
            onPress: () => {
              setAlert(hideAlert());
              openBubbleSettings();
            },
          },
        ],
      ),
    );

  return (
    <>
      {/* The GitHub APKs have no bubble (Play Protect blocks accessibility services outside Play). */}
      {on.hasBubble && (
      <TouchableOpacity
        style={styles.toggleRow}
        onPress={on.bubble ? openBubbleSettings : turnOnBubble}
        activeOpacity={0.7}
        accessibilityRole="button"
        testID="dictation-bubble-settings"
      >
        <View style={styles.toggleInfo}>
          <Text style={styles.toggleLabel}>Dictation bubble</Text>
          <Text style={styles.toggleDesc}>
            {on.bubble
              ? 'On. A mic shows beside your keyboard in any app.'
              : 'Speak in any app with your own keyboard. Recommended.'}
          </Text>
        </View>
        <Icon name={on.bubble ? 'check' : 'chevron-right'} size={18} color={on.bubble ? colors.primary : colors.textMuted} />
      </TouchableOpacity>
      )}
      <TouchableOpacity
        style={styles.toggleRow}
        onPress={() => {
          // Not in the list yet: Android's keyboard list. In the list: switch to it now.
          if (on.keyboard) showKeyboardPicker();
          else Linking.sendIntent('android.settings.INPUT_METHOD_SETTINGS').catch(showKeyboardPicker);
        }}
        onLongPress={showKeyboardPicker}
        activeOpacity={0.7}
        accessibilityRole="button"
        testID="dictation-keyboard-settings"
      >
        <View style={styles.toggleInfo}>
          <Text style={styles.toggleLabel}>Dictation keyboard</Text>
          <Text style={styles.toggleDesc}>
            {on.keyboard
              ? 'In use now. Tap to switch keyboards.'
              : 'A keyboard you speak to. Turn on Off Grid AI dictation, then switch to it.'}
          </Text>
        </View>
        <Icon name="external-link" size={16} color={colors.textMuted} />
      </TouchableOpacity>
      {!on.keyboard && (
        <TouchableOpacity
          style={styles.toggleRow}
          onPress={showKeyboardPicker}
          activeOpacity={0.7}
          accessibilityRole="button"
          testID="dictation-keyboard-switch"
        >
          <View style={styles.toggleInfo}>
            <Text style={[styles.toggleLabel, { color: colors.primary }]}>Switch to the dictation keyboard now</Text>
          </View>
        </TouchableOpacity>
      )}
    </>
  );
}
