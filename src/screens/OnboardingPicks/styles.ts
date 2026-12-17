/** The layout the three picks steps share: a full-screen scroll and a footer with one main action. */
import { StyleSheet } from 'react-native';
import { FONTS, SPACING, TYPOGRAPHY, TRACKING } from '../../constants';
import type { ThemeColors, ThemeShadows } from '../../theme';

export const createPicksStyles = (
  colors: ThemeColors,
  _shadows: ThemeShadows,
) => ({
  container: { flex: 1, backgroundColor: colors.background },
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.xl,
    paddingBottom: SPACING.xl,
    gap: SPACING.sm,
  },
  // Wide window, short list: the rows share the column's height, so no blank band under them.
  contentFill: { flexGrow: 1 },
  eyebrow: {
    ...TYPOGRAPHY.label,
    fontFamily: FONTS.mono,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wider,
    color: colors.textMuted,
  },
  title: { ...TYPOGRAPHY.h1, fontWeight: '300' as const, color: colors.text },
  description: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginBottom: SPACING.md,
  },
  section: {
    ...TYPOGRAPHY.label,
    fontFamily: FONTS.mono,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wider,
    color: colors.textMuted,
    marginTop: SPACING.lg,
  },
  group: { gap: SPACING.sm },
  offer: { gap: SPACING.sm, marginTop: SPACING.lg },
  note: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  footer: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
    // The list scrolls under it: a real surface with an edge, as the header has.
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderLight,
    backgroundColor: colors.background,
  },
  footerMain: { flex: 1 },
  // Wide: the buttons sit at the right at their own size, not stretched across the window.
  footerWide: { justifyContent: 'flex-end' as const },
  footerMainWide: { minWidth: 320 },
});
