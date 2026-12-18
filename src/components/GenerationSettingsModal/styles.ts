import { cardSurface } from '../../theme/surface';
import { StyleSheet } from 'react-native';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS, TRACKING } from '../../constants';

const createLayoutStyles = (_colors: ThemeColors) => ({
  flex1: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  contentContainer: {
    // The 24 pt gutter Model settings uses, so the sheet and the screen read as one surface.
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.lg,
  },
  bottomPadding: {
    height: 40,
  },
});

const createStatsStyles = (colors: ThemeColors) => ({
  statsBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.surface,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.xl,
    gap: SPACING.sm,
    flexWrap: 'wrap' as const,
  },
  statsLabel: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  statsValue: {
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
    fontWeight: '500' as const,
  },
  statsSeparator: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
});

/** The settings section header and card, shared by chat settings and Model Settings so their rows line up. */
export const createAccordionStyles = (colors: ThemeColors) => ({
  accordionHeaderNoMargin: {
    marginTop: 0,
  },
  accordionHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
    paddingVertical: SPACING.sm,
  },
  accordionTitle: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wider,
  },
  // Glass like every card (Mac, 2026-11-06).
  sectionCard: {
    ...cardSurface(colors),
    padding: SPACING.lg,
    marginBottom: SPACING.sm,
  },
  sectionLabel: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wider,
    marginTop: SPACING.xl,
    marginBottom: SPACING.md,
  },
});

const createSliderStyles = (colors: ThemeColors) => ({
  settingGroup: {
    marginBottom: SPACING.lg,
  },
  settingHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.sm,
  },
  settingLabel: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  settingValue: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    fontWeight: '400' as const,
  },
  settingDescription: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginBottom: SPACING.md,
  },
  /** A text field in a settings card: the same filled box the system prompt uses. */
  settingInput: {
    ...TYPOGRAPHY.bodySmall,
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: SPACING.md,
    minHeight: 44,
    color: colors.text,
    marginTop: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  settingWarning: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.warning,
    marginTop: SPACING.xs,
  },
  slider: {
    width: '100%' as const,
    height: 40,
  },
  sliderLabels: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    marginTop: -4,
  },
  sliderMinMax: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
  },
  clearCacheButton: {
    marginTop: SPACING.sm,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
  },
});

const createActionStyles = (colors: ThemeColors) => ({
  // The sheet's actions are rows with a hairline between them, not separate boxes.
  // Chat's own settings (thinking effort, suggestions): room above, the rows' hairline below.
  settingGroup: {
    paddingTop: SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
  },
  actionRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
    gap: SPACING.md,
  },
  actionText: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    flex: 1,
  },
  // Deleting is a quiet action here; the confirm that follows is where it is weighed.
  actionTextError: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
    flex: 1,
  },
  // A quiet text action sized to its words, not a full-width slab.
  resetButton: {
    alignSelf: 'flex-start' as const,
    minHeight: 44,
    justifyContent: 'center' as const,
  },
  resetButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
  deleteChatText: {
    ...TYPOGRAPHY.body,
    color: colors.error,
  },
  remoteNotice: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: SPACING.sm,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.md,
    padding: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  remoteNoticeText: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    flex: 1,
  },
});

const createModelPickerStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  modelPickerButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    backgroundColor: colors.background,
    padding: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: SPACING.sm,
  },
  modelPickerContent: {
    flex: 1,
  },
  modelPickerLabel: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginBottom: SPACING.xxs,
  },
  modelPickerValue: {
    ...TYPOGRAPHY.bodySmall,
    fontWeight: '500' as const,
    color: colors.text,
  },
  modelPickerList: {
    backgroundColor: colors.background,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: SPACING.md,
    overflow: 'hidden' as const,
  },
  modelPickerItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    padding: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modelPickerItemActive: {
    backgroundColor: colors.selectedFill,
  },
  modelPickerItemText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.text,
  },
  modelPickerItemDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  noModelsText: {
    padding: SPACING.lg,
    ...TYPOGRAPHY.h3,
    color: colors.textMuted,
    textAlign: 'center' as const,
  },
  classifierNote: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    fontStyle: 'italic' as const,
    marginTop: SPACING.sm,
  },
});

const createToggleStyles = (colors: ThemeColors) => ({
  modeToggleContainer: {
    marginBottom: SPACING.sm,
  },
  dimmed: { opacity: 0.5 },
  modeToggleInfo: {
    marginBottom: SPACING.sm,
  },
  modeToggleLabel: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    marginBottom: SPACING.sm,
  },
  modeToggleDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
  modeToggleButtons: {
    flexDirection: 'row' as const,
    gap: SPACING.sm,
  },
  modeButton: {
    flex: 1,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
    backgroundColor: 'transparent',
    alignItems: 'center' as const,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modeButtonActive: {
    backgroundColor: 'transparent',
    borderColor: colors.primary,
  },
  modeButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
  modeButtonTextActive: {
    color: colors.primary,
  },
  gpuLayersInline: {
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  advancedToggle: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: SPACING.md,
    marginTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: SPACING.xs,
  },
  advancedToggleText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wide,
  },
});

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  ...createLayoutStyles(colors),
  ...createStatsStyles(colors),
  ...createAccordionStyles(colors),
  ...createSliderStyles(colors),
  ...createActionStyles(colors),
  ...createModelPickerStyles(colors, shadows),
  ...createToggleStyles(colors),
});
