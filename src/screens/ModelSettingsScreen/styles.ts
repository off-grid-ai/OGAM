import { cardSurface } from '../../theme/surface';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS, TRACKING } from '../../constants';
import { createAccordionStyles } from '../../components/GenerationSettingsModal/styles';

export const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  flex1: { flex: 1 },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderBottomWidth: 0.5,
    borderBottomColor: colors.borderLight,
    zIndex: 1,
    gap: SPACING.md,
  },
  backButton: { padding: SPACING.xs },
  title: { ...TYPOGRAPHY.h2, flex: 1, color: colors.text },
  scrollView: { flex: 1 },
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.xxl,
  },
  section: { marginBottom: SPACING.lg },
  sectionTitle: {
    ...TYPOGRAPHY.label,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
    marginBottom: SPACING.md,
    letterSpacing: TRACKING.label,
  },
  settingHelp: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginBottom: SPACING.md,
  },
  textArea: {
    ...TYPOGRAPHY.bodySmall,
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: SPACING.md,
    color: colors.text,
    minHeight: 80,
    textAlignVertical: 'top' as const,
  },
  toggleRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  dimmed: { opacity: 0.5 },
  toggleInfo: { flex: 1, marginRight: SPACING.md },
  toggleLabel: { ...TYPOGRAPHY.body, color: colors.text },
  toggleDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  // An example under its switch, inline: a grey box here read as a card inside the card (hand test 72).
  toggleNote: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginBottom: SPACING.lg,
  },
  sliderSection: {
    marginTop: SPACING.lg,
    paddingTop: SPACING.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  sliderHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.xs,
  },
  sliderLabel: { ...TYPOGRAPHY.body, color: colors.text },
  sliderValue: { ...TYPOGRAPHY.body, fontWeight: '400' as const, color: colors.primary },
  sliderDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginBottom: SPACING.sm,
  },
  warningText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.warning,
    marginTop: SPACING.xs,
  },
  slider: { width: '100%' as const, height: 40 },
  strategyButtons: {
    flexDirection: 'row' as const,
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  settingSection: { marginTop: SPACING.lg },
  // Space between two cards on one tab, so they do not stack as one (hand test 72).
  sectionGap: { marginTop: SPACING.md },
  footnote: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted, marginTop: SPACING.sm, marginHorizontal: SPACING.xs },
  settingLabel: { ...TYPOGRAPHY.body, color: colors.text, marginBottom: SPACING.xs },
  settingDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginBottom: SPACING.md,
  },
  buttonRow: { flexDirection: 'row' as const, gap: SPACING.sm },
  systemPromptContainer: {
    marginBottom: SPACING.md,
  },
  // The same section header as chat settings, so a section shared by both (Video) lines up in each.
  sectionsGroup: {
    ...cardSurface(colors),
    paddingHorizontal: SPACING.lg,
    marginTop: SPACING.md,
  },
  accordionHeader: createAccordionStyles(colors).accordionHeader,
  accordionTitle: createAccordionStyles(colors).accordionTitle,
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
  resetButton: {
    alignSelf: 'center' as const,
    marginTop: SPACING.lg,
  },
  clearCacheRow: {
    justifyContent: 'center' as const,
    paddingVertical: SPACING.sm,
  },
  clearCacheText: {
    color: colors.primary,
    fontWeight: '500' as const,
  },
});
