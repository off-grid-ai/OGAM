import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { EMPTY_LIVE_TRANSCRIPT, liveTranscriptParts, type LiveTranscript } from '@offgrid/speech';
import { whisperService } from '../../services/whisperService';
import { useThemedStyles } from '../../theme';
import { createStyles } from './styles';

/**
 * What you have said so far, in the message box's text row while the mic records: where the words land
 * when you stop. Settled words are full colour, the newest guess is lighter. The row grows to three
 * lines, then keeps the newest ones in view.
 */
export const LiveWords: React.FC<{
  /** Shown as a guess when the engine streams plain text instead of slices (Qwen3-ASR). */
  fallbackText?: string;
  /** Shown until the first word, in an empty box. */
  placeholder?: string;
}> = ({ fallbackText, placeholder }) => {
  const styles = useThemedStyles(createStyles);
  const [transcript, setTranscript] = useState<LiveTranscript>(EMPTY_LIVE_TRANSCRIPT);
  useEffect(() => whisperService.onLiveTranscript(setTranscript), []);
  const sliced = liveTranscriptParts(transcript);
  const parts = sliced.length > 0 || !fallbackText ? sliced : [{ text: fallbackText, final: false }];
  if (parts.length === 0 && !placeholder) return null;

  return (
    <View style={styles.liveWordsRow}>
      <Text testID="voice-live-transcript" accessibilityLiveRegion="polite" style={styles.liveWords}>
        {parts.length === 0 ? <Text style={styles.liveWordsGuess}>{placeholder}</Text> : null}
        {parts.map((part, index) => (
          <Text key={index} style={part.final ? undefined : styles.liveWordsGuess}>
            {part.text}
          </Text>
        ))}
      </Text>
    </View>
  );
};
