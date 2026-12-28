import React, { useRef, useEffect, useState } from 'react';
import {
  View,
  Animated,
  Vibration,
  Linking,
} from 'react-native';
import { TouchableOpacity } from '../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import ReanimatedAnimated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { useTheme, useThemedStyles } from '../../theme';
import {
  CustomAlert,
  showAlert,
  hideAlert,
  AlertState,
  initialAlertState,
} from '../CustomAlert';
import { createStyles } from './styles';
import {
  LoadingState,
  TranscribingState,
  UnavailableButton,
  DownloadingButton,
  ButtonIcon,
} from './states';
import { deriveVoiceButtonState } from './derive';
import { LivePreview } from './LivePreview';
import { useWhisperStore } from '../../stores';
import { useMicPermissionDenied } from '../../hooks/useMicPermissionDenied';
import logger from '../../utils/logger';
import { quickDictationModelId } from '../../services/quickDictationModel';
import {
  buildVoiceRecordGesture,
  type VoiceRecordCallbacks,
  type VoiceRecordInteractionMode,
} from './voiceRecordGesture';

export type { VoiceRecordInteractionMode } from './voiceRecordGesture';

const DOWNLOAD_MODEL_SIZE_MB = 142;
/** The 44 pt mic grows by up to 6.6 pt a side while recording: inside the message box's 8 pt padding. */
const RECORDING_SCALE = { rest: 1.2, peak: 1.3 };

interface VoiceRecordButtonProps {
  isRecording: boolean;
  isAvailable: boolean;
  isModelLoading?: boolean;
  isTranscribing?: boolean;
  partialResult: string;
  error?: string | null;
  disabled?: boolean;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onCancelRecording: () => void;
  onInteractionModeChange?: (mode: VoiceRecordInteractionMode) => void;
  asSendButton?: boolean;
}

type VoiceButtonStyles = ReturnType<typeof createStyles>;

/** Chat-mode recording button style stack. Extracted to module scope to
 *  keep the component's cyclomatic complexity under the lint limit. */
const buildChatButtonStyle = (
  styles: VoiceButtonStyles,
  opts: { asSendButton: boolean; isRecording: boolean; disabled?: boolean },
) => [
  styles.button,
  opts.asSendButton && styles.buttonAsSend,
  opts.isRecording && styles.buttonRecording,
  opts.disabled && styles.buttonDisabled,
];

/** Audio-mode (tap-to-toggle) busy face: the load vs transcribe spinner. Audio mode has no
 *  hold gesture, so it can safely replace the whole button while busy. Module scope keeps the
 *  pick out of the component's complexity budget. */
const AudioBusyFace: React.FC<{ kind: 'loading' | 'transcribing' }> = ({
  kind,
}) =>
  kind === 'loading' ? (
    <LoadingState asSendButton={false} />
  ) : (
    <TranscribingState asSendButton={false} />
  );

/** The inner face of the chat-mode hold button — a spinner while a cold model load /
 *  transcription is in flight, the mic otherwise. Extracted to module scope so the
 *  branch stays out of the component's cyclomatic-complexity budget, and so the ONE
 *  gesturable wrapper can swap its face without ever unmounting (the slide-to-cancel /
 *  ghost-recording fix). */
const ChatButtonFace: React.FC<{
  kind: 'loading' | 'transcribing' | 'ready' | 'downloading' | 'unavailable';
  buttonStyle: ReturnType<typeof buildChatButtonStyle>;
  isRecording: boolean;
}> = ({ kind, buttonStyle, isRecording }) => {
  if (kind === 'loading') return <LoadingState asSendButton />;
  if (kind === 'transcribing') return <TranscribingState asSendButton />;
  return (
    <View style={buttonStyle}>
      <ButtonIcon asSendButton isRecording={isRecording} />
    </View>
  );
};

/** The mic when its permission is denied: the unavailable glyph, and a tap that explains why and
 *  opens Settings. Module scope keeps it out of the component's size budget. */
const MicDeniedButton: React.FC<{ asSendButton: boolean }> = ({ asSendButton }) => {
  const styles = useThemedStyles(createStyles);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);
  const openSettings = () => {
    setAlertState(hideAlert());
    Linking.openSettings().catch(err => {
      logger.error('[VoiceRecordButton] Could not open Settings:', err);
    });
  };
  return (
    <View style={styles.container}>
      <TouchableOpacity
        testID="voice-record-button-mic-denied"
        style={styles.buttonWrapper}
        accessibilityRole="button"
        accessibilityLabel="Microphone access is off"
        onPress={() =>
          setAlertState(
            showAlert(
              'Microphone Access Is Off',
              'Turn on microphone access for Off Grid AI in Settings to talk instead of type.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Open Settings', onPress: openSettings },
              ],
            ),
          )
        }
      >
        <UnavailableButton asSendButton={asSendButton} />
      </TouchableOpacity>
      <CustomAlert
        visible={alertState.visible}
        title={alertState.title}
        message={alertState.message}
        buttons={alertState.buttons}
        onClose={() => setAlertState(hideAlert())}
      />
    </View>
  );
};

export const VoiceRecordButton: React.FC<VoiceRecordButtonProps> = ({
  isRecording,
  isAvailable,
  isModelLoading,
  isTranscribing,
  partialResult,
  error: _error,
  disabled,
  onStartRecording,
  onStopRecording,
  onCancelRecording,
  onInteractionModeChange,
  asSendButton = false,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const downloadModel = useWhisperStore(s => s.downloadModel);
  const downloadProgressById = useWhisperStore(s => s.downloadProgressById);
  const isMicPermissionDenied = useMicPermissionDenied();
  // The ONE derivation of what the mic renders (see derive.ts): a background STT
  // download is never the busy spinner — that is reserved for a tap-triggered
  // model load and live transcription.
  const buttonState = deriveVoiceButtonState({
    isAvailable,
    isModelLoading: !!isModelLoading,
    isTranscribing: !!isTranscribing,
    isRecording,
    downloadProgressById,
    isMicPermissionDenied,
  });
  // State-machine trace: which face the mic renders. This is the crux of the
  // slide-to-cancel / release-during-load behaviour — when kind flips to 'loading'
  // the hold-to-record view (and its PanResponder) is replaced by a gesture-less
  // spinner, so the finger that is still down loses its cancel affordance.
  // Logged when the face changes, not on every render: per render it filled the 500-line debug log
  // within seconds, and the log people send for support held nothing else.
  const loggedFace = useRef('');
  const face = `${buttonState.kind}|${asSendButton}|${isRecording}`;
  if (loggedFace.current !== face) {
    loggedFace.current = face;
    logger.log(
      '[VoiceButton-SM] kind=',
      buttonState.kind,
      'asSend=',
      asSendButton,
      'recording=',
      isRecording,
    );
  }

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const cancelOffsetX = useRef(new Animated.Value(0)).current;
  const isDraggingToCancel = useRef(false);
  const recordingRef = useRef(isRecording);
  recordingRef.current = isRecording;
  const tapLockedRef = useRef(false);
  const tapLockObservedRecordingRef = useRef(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isTapLocked, setTapLocked] = useState(false);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  const rippleScale = useSharedValue(1);
  const rippleOpacity = useSharedValue(0);

  useEffect(() => {
    if (isRecording) {
      rippleScale.value = 1;
      rippleOpacity.value = 0.4;
      rippleScale.value = withRepeat(
        withTiming(2.2, { duration: 1200, easing: Easing.out(Easing.ease) }),
        -1,
        false,
      );
      rippleOpacity.value = withRepeat(
        withTiming(0, { duration: 1200, easing: Easing.out(Easing.ease) }),
        -1,
        false,
      );
    } else {
      rippleScale.value = 1;
      rippleOpacity.value = 0;
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRecording]);

  const rippleStyle = useAnimatedStyle(() => ({
    transform: [{ scale: rippleScale.value }],
    opacity: rippleOpacity.value,
  }));

  const callbacksRef = useRef<VoiceRecordCallbacks>({
    onStartRecording,
    onStopRecording,
    onCancelRecording,
    onInteractionModeChange,
  });
  callbacksRef.current = {
    onStartRecording,
    onStopRecording,
    onCancelRecording,
    onInteractionModeChange,
  };

  useEffect(
    () => () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
      callbacksRef.current.onInteractionModeChange?.('idle');
    },
    [],
  );

  useEffect(() => {
    if (!isTapLocked) return;
    if (isRecording) {
      tapLockObservedRecordingRef.current = true;
      return;
    }
    if (tapLockObservedRecordingRef.current || _error) {
      tapLockedRef.current = false;
      tapLockObservedRecordingRef.current = false;
      setTapLocked(false);
      onInteractionModeChange?.('idle');
    }
  }, [isRecording, isTapLocked, _error, onInteractionModeChange]);

  useEffect(() => {
    if (isRecording) {
      // Jump the mic noticeably bigger the instant it's pressed (like WhatsApp), so it's obvious the
      // hold registered, then breathe gently around that enlarged size while recording.
      pulseAnim.setValue(RECORDING_SCALE.rest);
      const pulse = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: RECORDING_SCALE.peak,
            duration: 600,
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: RECORDING_SCALE.rest,
            duration: 600,
            useNativeDriver: true,
          }),
        ]),
      );
      pulse.start();
      return () => pulse.stop();
    }
    pulseAnim.setValue(1);
  }, [isRecording, pulseAnim]);

  const panResponder = useRef(
    buildVoiceRecordGesture({
      isDraggingToCancel,
      cancelOffsetX,
      callbacksRef,
      recordingRef,
      tapLockedRef,
      tapLockObservedRecordingRef,
      longPressTimerRef,
      setTapLocked,
    }),
  ).current;

  const handleUnavailableTap = () => {
    setAlertState(
      showAlert(
        'Download Voice Model',
        `Download Whisper Base to enable voice input? (${DOWNLOAD_MODEL_SIZE_MB} MB)`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Download',
            onPress: () => {
              setAlertState(hideAlert());
              downloadModel(quickDictationModelId()).catch(err => {
                logger.error('[VoiceRecordButton] Download failed:', err);
              });
            },
          },
        ],
      ),
    );
  };

  const alert = (
    <CustomAlert
      visible={alertState.visible}
      title={alertState.title}
      message={alertState.message}
      buttons={alertState.buttons}
      onClose={() => setAlertState(hideAlert())}
    />
  );

  // Audio mode (tap-to-toggle) has no hold gesture, so a load/transcribe spinner can
  // safely REPLACE the button. Chat mode (asSendButton, tap-to-lock or hold + slide-to-cancel)
  // must NOT early-return here: replacing the button with a bare spinner unmounts the
  // PanResponder mid-hold, severing the finger's gesture the instant a cold model load
  // begins — that is what broke slide-to-cancel and left a ghost recording on release
  // (no responderRelease reached a handler). Chat mode keeps ONE gesturable wrapper
  // mounted across ready/loading/transcribing and swaps only the inner face (below).
  if (
    !asSendButton &&
    (buttonState.kind === 'loading' || buttonState.kind === 'transcribing')
  ) {
    return (
      <View style={styles.container}>
        <AudioBusyFace kind={buttonState.kind} />
        {alert}
      </View>
    );
  }

  if (buttonState.kind === 'micDenied') {
    return <MicDeniedButton asSendButton={asSendButton} />;
  }

  if (
    buttonState.kind === 'downloading' ||
    buttonState.kind === 'unavailable'
  ) {
    return (
      <View style={styles.container}>
        <TouchableOpacity
          testID="voice-record-button-unavailable"
          style={styles.buttonWrapper}
          onPress={handleUnavailableTap}
          disabled={buttonState.kind === 'downloading'}
        >
          {buttonState.kind === 'downloading' ? (
            <DownloadingButton
              asSendButton={asSendButton}
              progress={buttonState.progress}
            />
          ) : (
            <UnavailableButton asSendButton={asSendButton} />
          )}
        </TouchableOpacity>
        {alert}
      </View>
    );
  }

  const buttonStyle = buildChatButtonStyle(styles, {
    asSendButton,
    isRecording,
    disabled,
  });

  // ── Audio mode: tap-to-toggle (tap to start, tap to stop & send) ───────────
  if (!asSendButton) {
    const handleToggle = () => {
      if (disabled) return;
      Vibration.vibrate(50);
      if (isRecording) {
        onStopRecording();
      } else {
        onStartRecording();
      }
    };

    return (
      <View style={styles.container}>
        {isRecording && (
          <ReanimatedAnimated.View style={[styles.rippleRing, rippleStyle]} />
        )}
        <Animated.View
          style={[
            styles.buttonWrapper,
            { transform: [{ scale: isRecording ? pulseAnim : 1 }] },
          ]}
        >
          <TouchableOpacity
            testID="voice-record-button-audio"
            onPress={handleToggle}
            disabled={disabled}
            activeOpacity={0.7}
          >
            <View
              style={[
                styles.button,
                styles.buttonAudio,
                isRecording && styles.buttonRecording,
                disabled && styles.buttonDisabled,
              ]}
            >
              {isRecording ? (
                <Icon name="square" size={24} color={colors.surface} />
              ) : (
                <ButtonIcon
                  asSendButton={false}
                  isRecording={false}
                  size={30}
                />
              )}
            </View>
          </TouchableOpacity>
        </Animated.View>
        {alert}
      </View>
    );
  }

  // ── Chat mode: hold-to-record with slide-to-cancel ─────────────────────────
  // The mic follows the finger (translateX) and scales up while pressed. The "Slide to cancel"
  // hint is NOT drawn here — it lives inline in the composer (ChatInput), the WhatsApp pattern —
  // so it's always visible and never overlaps the mic. The gesturable wrapper stays mounted across
  // ready/loading so the hold + slide + release gesture is continuous even through a cold load.
  return (
    <View style={styles.container}>
      {isRecording && <LivePreview fallbackText={partialResult} />}
      {isRecording && (
        <ReanimatedAnimated.View style={[styles.rippleRing, rippleStyle]} />
      )}
      <Animated.View
        testID="voice-record-button"
        accessible
        accessibilityRole="button"
        accessibilityLabel={
          tapLockedRef.current || isRecording
            ? 'Stop voice recording'
            : 'Start voice recording'
        }
        style={[
          styles.buttonWrapper,
          {
            transform: [
              { scale: isRecording ? pulseAnim : 1 },
              { translateX: cancelOffsetX },
            ],
          },
        ]}
        {...(disabled ? {} : panResponder.panHandlers)}
      >
        <ChatButtonFace
          kind={buttonState.kind}
          buttonStyle={buttonStyle}
          isRecording={isRecording}
        />
      </Animated.View>
      {alert}
    </View>
  );
};
