import { StyleSheet } from 'react-native';
import { SPACING, TYPOGRAPHY, RADIUS, TRACKING } from '../constants';
import type { ThemeColors, ThemeShadows } from '../theme';
import { cardSurface } from '../theme/surface';

// Split out of SettingsScreen, which was 723 lines against a 500-line cap: two hundred of them were
// this style sheet. Same pattern the Storage and Remote Servers screens already use.
// Settings follows brand's Mobile profile: 24px screen padding, groups on the one card surface with
// hairlines between rows, and emerald only for what is chosen (desktop's selected state).
export const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: { flex: 1, backgroundColor: colors.background },
  scrollView: { flex: 1 },
  // Pro on a wide window: the columns at their own height, the pictures of Pro features below.
  proColumnsWide: { flexGrow: 0, flexShrink: 1 },
  proPictures: {
    flex: 1,
    minHeight: 280,
    paddingHorizontal: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  // Wide: two columns side by side that share the window.
  wideColumns: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: SPACING.xl,
  },
  wideColumn: {
    flex: 1,
    minWidth: 0,
  },
  // Wide: the four groups two by two, in the same gaps as the columns below.
  groupGrid: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, columnGap: SPACING.xl },
  groupCell: { flexGrow: 1, flexBasis: '40%' as const },
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.xxl,
  },
  // No track: three glyphs on the row, the chosen one marked in grey (hand test 42: a grey track
  // with an emerald cell read as a second main action).
  // Pulled back so the 44 pt choices sit in a normal-height row.
  themeSelector: {
    flexDirection: 'row' as const,
    gap: SPACING.xxs,
    marginVertical: -8,
    // The last glyph lands on the chevron column of the rows below (its 44 pt frame centres it 14 pt in).
    marginRight: -14, // balance-ok: 44pt touch frame pulled back
  },
  // 44 pt choices (they were 34 x 30): each is a target on its own.
  themeSelectorOption: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.md,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  themeSelectorOptionActive: {
    backgroundColor: colors.surfaceLight,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  // One line under a page's header: what its list does.
  pageLead: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginBottom: SPACING.lg,
  },
  navSection: {
    ...cardSurface(colors),
    marginBottom: SPACING.lg,
    overflow: 'hidden' as const,
  },
  navItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    padding: SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
  },
  navItemLast: { borderBottomWidth: 0 },
  navItemIcon: {
    width: 28,
    height: 28,
    borderRadius: RADIUS.md,
    backgroundColor: 'transparent',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginRight: SPACING.md,
  },
  navItemContent: { flex: 1 },
  navItemSwitch: { marginLeft: SPACING.md },
  navItemTitle: {
    ...TYPOGRAPHY.body,
    fontWeight: '400' as const,
    color: colors.text,
  },
  navItemDesc: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  section: { marginBottom: SPACING.lg },
  aboutRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.sm,
  },
  aboutLabel: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  aboutValue: {
    ...TYPOGRAPHY.body,
    fontWeight: '400' as const,
    color: colors.text,
  },
  aboutText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
  },
  devButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.sm,
    paddingVertical: SPACING.md,
    marginTop: SPACING.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'dashed' as const,
    borderRadius: RADIUS.md,
  },
  devButtonGroup: { gap: SPACING.md },
  devButtonText: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted },
  proCardText: { flex: 1 },
  proTitleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    marginBottom: SPACING.xxs,
  },
  // "PRO" is a label beside the row's name, not a pill.
  proBadge: {},
  proBadgeText: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.textSecondary,
    letterSpacing: TRACKING.wide,
  },
  proDesc: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  // The same 28 pt icon column and 12 pt gap as every other Settings row, so the Pro row lines up.
  proIconContainer: {
    width: 28,
    height: 28,
    borderRadius: RADIUS.md,
    backgroundColor: 'transparent',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  proNavButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    ...cardSurface(colors),
    padding: SPACING.md,
    gap: SPACING.md,
    marginBottom: SPACING.lg,
    minHeight: 44,
  },
  proNavTitle: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
});
