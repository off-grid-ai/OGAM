import React from 'react';
import { View, StyleSheet, ViewStyle } from 'react-native';
import Animated, { css } from 'react-native-reanimated';
import { useTheme } from '../theme';

import { SPACING } from '../constants';
import { useReducedMotion } from '../hooks/useReducedMotion';
const WAVE_MS = 1050;
const FADE_MS = 1800;

const wave = css.keyframes({
  '0%': { transform: [{ translateY: 0 }] },
  '50%': { transform: [{ translateY: -7 }] },
  '100%': { transform: [{ translateY: 0 }] },
});

/** With Animations off nothing moves, but work in progress still has to show: each dot dims in turn. */
const fade = css.keyframes({
  '0%': { opacity: 1 },
  '50%': { opacity: 0.25 },
  '100%': { opacity: 1 },
});

const waveStyles = css.create({
  dot: {
    animationName: wave,
    animationDuration: WAVE_MS,
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  // Each dot trails the one before it by 160 ms. On an endless wave, starting a cycle part-way
  // through (a negative delay) gives the same offset as waiting. Reanimated 4.2 queues a positive
  // delay in a list the UI and JS threads change without a lock, and the dots mount and unmount
  // often enough that it crashed Android (SIGSEGV in DelayedItemsManager::pop).
  second: { animationDelay: 160 - WAVE_MS },
  third: { animationDelay: 320 - WAVE_MS },
});

// The same negative delays, for the reason above.
const fadeStyles = css.create({
  dot: {
    animationName: fade,
    animationDuration: FADE_MS,
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  second: { animationDelay: FADE_MS / 3 - FADE_MS },
  third: { animationDelay: (2 * FADE_MS) / 3 - FADE_MS },
});

interface LoadingDotsProps {
  /** Kept for existing callers. The dots always use the theme accent. */
  color?: string;
  /** Diameter in points. The dots stay circular at any size. */
  size?: number;
  style?: ViewStyle;
  testID?: string;
}

/**
 * The three-dot busy animation - the ONE loader in this app. It exists as its own component
 * because it had two homes: the animation inside ThinkingIndicator, and a platform
 * ActivityIndicator inside Button. A ring spinner on a button reads as a retry glyph, not as
 * work in progress, so a paired device and a shared file both looked like they had failed.
 * Every busy state renders this, and the animation is defined once.
 */
export const LoadingDots: React.FC<LoadingDotsProps> = ({
  size = 6,
  style,
  testID,
}) => {
  const { colors } = useTheme();
  const motion = useReducedMotion() ? fadeStyles : waveStyles;

  const dotStyle = {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: colors.primary,
  };

  return (
    <View
      style={[styles.dots, style]}
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel="Working"
    >
      <Animated.View style={[styles.dot, dotStyle, motion.dot]} />
      <Animated.View style={[styles.dot, dotStyle, motion.dot, motion.second]} />
      <Animated.View style={[styles.dot, dotStyle, motion.dot, motion.third]} />
    </View>
  );
};

const styles = StyleSheet.create({
  dots: {
    flexDirection: 'row',
    alignItems: 'center',
    // The dots are a fixed width. Without this they give up width to a sibling label on a
    // narrow screen and the animation collapses.
    flexShrink: 0,
  },
  dot: {
    marginHorizontal: SPACING.xxs,
  },
});
