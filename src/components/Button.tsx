import React from 'react';
import { StyleSheet, Text, ViewStyle, TextStyle } from 'react-native';
import { TouchableOpacity } from './Touchable';
import type { AccessibilityRole, AccessibilityState } from 'react-native';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { SPACING, TYPOGRAPHY, RADIUS } from '../constants';
import { LoadingDots } from './LoadingDots';

/** Height of a rendered text line as a multiple of its font size, on both platforms. */
const LOADER_LINE_BOX = 1.4;

interface ButtonProps {
  title: string;
  onPress: () => void;
  /** `hero`: the one main action on a screen or sheet: an emerald wash with emerald text (a solid
   *  block of colour was too loud). An icon beside its label takes `colors.primary`. */
  variant?: 'primary' | 'hero' | 'filled' | 'secondary' | 'outline' | 'ghost' | 'danger';
  size?: 'small' | 'medium' | 'large';
  /** Highlighted state for toggle buttons */
  active?: boolean;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: ViewStyle;
  textStyle?: TextStyle;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityState?: AccessibilityState;
  accessibilityRole?: AccessibilityRole;
}

export const Button: React.FC<ButtonProps> = ({
  title,
  onPress,
  variant = 'primary',
  size = 'medium',
  active = false,
  disabled = false,
  loading = false,
  icon,
  style,
  textStyle,
  testID,
  accessibilityLabel,
  accessibilityState,
  accessibilityRole = 'button',
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);

  const buttonStyles = [
    styles.button,
    styles[`button_${variant}`],
    styles[`button_${size}`],
    active && styles.button_active,
    disabled && styles.button_disabled,
    style,
  ];

  const textStyles = [
    styles.text,
    styles[`text_${variant}`],
    styles[`text_${size}`],
    active && styles.text_active,
    disabled && styles.text_disabled,
    textStyle,
  ];

  return (
    <TouchableOpacity
      style={buttonStyles}
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.7}
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={accessibilityState}
    >
      {loading ? (
        // The dots, not a ring spinner: a rotating ring on a button reads as a retry glyph, so
        // "Pair" and "Share" both looked like they had failed the moment they started working.
        <LoadingDots
          color={variant === 'filled' ? colors.background : variant === 'hero' || variant === 'primary' ? colors.primary : colors.textSecondary}
          style={styles[`loader_${size}`]}
        />
      ) : (
        <>
          {icon}
          {title ? <Text style={textStyles}>{title}</Text> : null}
        </>
      )}
    </TouchableOpacity>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  button: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: RADIUS.md,
    gap: SPACING.sm,
    // Never wider than what holds it: a long label (German, a foldable's column) wraps instead.
    maxWidth: '100%' as const,
  },
  // The screen's main action: lifted on the surface layer with the brand's soft emerald halo
  // (brand/DESIGN_PHILOSOPHY.md: "Primary actions carry a soft emerald halo"), not a flat bright outline.
  // A quiet action on the field: the card surface and a hairline, no glow (the slab look on Model
  // settings and Storage). The one main action uses `hero`.
  button_primary: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
  },
  // The one main action: a wash of emerald, an emerald hairline and the brand's faint halo. Clearly the
  // way on, without a block of colour (brand: "Primary actions carry a soft emerald halo").
  button_hero: {
    backgroundColor: `${colors.primary}1A`,
    borderWidth: 1,
    borderColor: `${colors.primary}59`,
    boxShadow: '0px 0px 22px rgba(52,211,153,0.12)',
  },
  // A still, symmetric screen (onboarding): nothing else competes, so the one action is a solid block
  // of emerald and wins the squint test over the headline (ui-balance §6). Working screens keep `hero`.
  button_filled: {
    backgroundColor: colors.primary,
  },
  button_secondary: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.border,
  },
  button_outline: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  button_ghost: {
    backgroundColor: 'transparent',
  },
  button_danger: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.error,
  },
  button_active: {
    borderColor: colors.primary,
  },
  button_small: {
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.md,
  },
  button_medium: {
    paddingVertical: SPACING.lg,
    paddingHorizontal: SPACING.lg,
  },
  button_large: {
    paddingVertical: SPACING.lg,
    paddingHorizontal: SPACING.xl,
  },
  // A disabled button dims once and its label turns neutral: a faded emerald on a faded pill read
  // about 2:1 (hand test 67), and grey text under 40% opacity was worse (hand test 65).
  button_disabled: {
    opacity: 0.6,
  },
  text: {
    ...TYPOGRAPHY.body,
    fontWeight: '400' as const,
    flexShrink: 1,
    textAlign: 'center' as const,
  },
  text_primary: {
    color: colors.primary,
  },
  text_hero: {
    color: colors.primary,
    fontWeight: '500' as const,
  },
  text_filled: {
    color: colors.background,
    fontWeight: '500' as const,
  },
  text_secondary: {
    color: colors.text,
  },
  text_outline: {
    color: colors.textSecondary,
  },
  text_ghost: {
    color: colors.textSecondary,
  },
  text_danger: {
    color: colors.error,
  },
  text_active: {
    color: colors.primary,
  },
  text_disabled: {
    color: colors.textSecondary,
  },
  text_small: {
    fontSize: TYPOGRAPHY.h3.fontSize,
  },
  text_medium: {
    fontSize: TYPOGRAPHY.body.fontSize,
  },
  text_large: {
    fontSize: TYPOGRAPHY.h2.fontSize,
  },
  // A 6pt row of dots is shorter than the label it replaces, so a button would shrink the
  // instant it started working. The loader claims the same line box as the text it stands in
  // for - same token font size, same 1.4 line-box ratio - so the button holds its height.
  loader_small: {
    minHeight: TYPOGRAPHY.h3.fontSize * LOADER_LINE_BOX,
  },
  loader_medium: {
    minHeight: TYPOGRAPHY.body.fontSize * LOADER_LINE_BOX,
  },
  loader_large: {
    minHeight: TYPOGRAPHY.h2.fontSize * LOADER_LINE_BOX,
  },
});
