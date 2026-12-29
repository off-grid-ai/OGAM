import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { TouchableOpacity } from '../Touchable';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { RADIUS, TYPOGRAPHY } from '../../constants';

const RING = 30;
const STROKE = 2;
const R = (RING - STROKE) / 2;
const LENGTH = 2 * Math.PI * R;
/** With nothing to measure yet, a quarter of the ring turns. */
const UNMEASURED = 0.25;

/** The chat header's media icon: here only while a picture or clip is being made, or one failed. */
export const MediaJobsIcon: React.FC<{
  count: number;
  fraction: number | null;
  failed: boolean;
  onPress: () => void;
}> = ({ count, fraction, failed, onPress }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const turn = useRef(new Animated.Value(0)).current;
  const turning = count > 0 && fraction === null && !reduced;
  useEffect(() => {
    if (!turning) {
      turn.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(turn, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [turning, turn]);

  const percent = fraction === null ? null : Math.round(fraction * 100);
  const label = failed
    ? t('A picture or video needs your attention')
    : percent === null ? t('Picture or video in progress') : t('Picture or video in progress: {0}%', percent);
  const tint = failed ? colors.error : colors.primary;
  return (
    <TouchableOpacity style={styles.button} onPress={onPress} testID="media-jobs-icon" accessibilityRole="button" accessibilityLabel={label}>
      {count > 0 && (
        <Animated.View
          style={[styles.ring, { transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}
          testID={percent === null ? 'media-jobs-ring-working' : 'media-jobs-ring'}
        >
          <Svg width={RING} height={RING}>
            <Circle cx={RING / 2} cy={RING / 2} r={R} stroke={colors.border} strokeWidth={STROKE} fill="none" />
            <Circle
              cx={RING / 2}
              cy={RING / 2}
              r={R}
              stroke={tint}
              strokeWidth={STROKE}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={`${LENGTH} ${LENGTH}`}
              strokeDashoffset={LENGTH * (1 - (fraction ?? UNMEASURED))}
              transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
            />
          </Svg>
        </Animated.View>
      )}
      <Icon name={failed ? 'alert-circle' : 'image'} size={14} color={tint} />
      {count > 1 && (
        <View style={styles.badge} testID="media-jobs-count">
          <Text style={styles.badgeText} maxFontSizeMultiplier={1}>{count}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
};

const createStyles = (colors: ThemeColors) => ({
  button: {
    width: 44,
    height: 44,
    margin: -7, // balance-ok: 44pt touch frame pulled back, like the header's other icons
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  ring: { position: 'absolute' as const, width: RING, height: RING },
  badge: {
    position: 'absolute' as const,
    top: 2, // balance-ok: sits on the ring's corner
    right: 2, // balance-ok: sits on the ring's corner
    minWidth: 16,
    height: 16,
    borderRadius: RADIUS.md,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.primary,
  },
  badgeText: { ...TYPOGRAPHY.label, letterSpacing: 0, color: colors.background },
});
