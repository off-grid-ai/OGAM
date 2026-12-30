import { cardSurface } from '../../theme/surface';
import { TYPOGRAPHY, SPACING, RADIUS, TRACKING } from '../../constants';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { createImageModelsStyles } from './imageStyles';

const createBaseStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  flex1: { flex: 1 },
  backButton: { padding: SPACING.xs, marginRight: SPACING.sm },
  container: { flex: 1, backgroundColor: colors.background },
  // 44 pt frames (they were 28), pulled back so the header keeps its height.
  downloadManagerButton: {
    width: 44,
    height: 44,
    margin: -8,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    position: 'relative' as const,
  },
  downloadBadge: {
    position: 'absolute' as const,
    top: 2,
    right: 2,
    backgroundColor: colors.primary,
    borderRadius: RADIUS.lg,
    minWidth: 18,
    height: 18,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: SPACING.xs,
  },
  downloadBadgeText: { ...TYPOGRAPHY.label, color: colors.text },
  imageTabContent: { flex: 1 },
  // Glass like every card.
  importProgressCard: {
    ...cardSurface(colors),
    marginHorizontal: SPACING.md,
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
    padding: SPACING.lg,
    gap: SPACING.md,
  },
  importProgressHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  importProgressText: { ...TYPOGRAPHY.bodySmall, color: colors.text, flex: 1 },
  importProgressPercent: { ...TYPOGRAPHY.meta, color: colors.textMuted, textAlign: 'center' as const },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    gap: SPACING.lg,
  },
  loadingText: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  // Top padding keeps the first card off the list's clip edge, under the search row.
  listContent: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.sm, paddingBottom: SPACING.xxl },
  // The list's own padding is taken back: the cards inside bring theirs.
  detailIntro: { marginHorizontal: -SPACING.xl, marginTop: -SPACING.sm, marginBottom: SPACING.sm },
  // Wide: a model tile in the grid, a card of its own.
  modelTile: { borderRadius: RADIUS.lg },
  tileCell: { paddingHorizontal: SPACING.xs },
  // The cells' own side padding is taken back, so the grid lines up with the search bar.
  tileRow: { marginHorizontal: -SPACING.xs, marginBottom: SPACING.sm },
  // A quiet line, not an amber box: what runs where, said once in the page's own voice.
  deviceBanner: {
    paddingVertical: SPACING.xs,
    marginBottom: SPACING.md,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
  },
  deviceBannerText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary, flex: 1 },
  deviceBannerWarning: { color: colors.error, marginTop: SPACING.xxs },
  emptyCard: { alignItems: 'center' as const, padding: SPACING.xxl },
  emptyText: { ...TYPOGRAPHY.body, color: colors.textSecondary, textAlign: 'center' as const },
});

const createFilterStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  filterBar: { marginBottom: SPACING.xs, paddingBottom: SPACING.xs },
  filterPillRow: {
    paddingHorizontal: SPACING.xl,
    gap: SPACING.sm,
    alignItems: 'center' as const,
  },
  filterPill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.xxl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: SPACING.xs,
  },
  filterPillActive: { backgroundColor: `${colors.primary}25`, borderColor: colors.primary },
  filterPillText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  filterPillTextActive: { color: colors.primary },
  filterCountBadge: {
    backgroundColor: colors.primary,
    borderRadius: RADIUS.lg,
    minWidth: 18,
    height: 18,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: SPACING.xs,
  },
  filterCountText: { ...TYPOGRAPHY.labelSmall, color: colors.background, fontWeight: '500' as const },
  clearFiltersButton: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm },
  clearFiltersText: { ...TYPOGRAPHY.bodySmall, color: colors.error },
  filterExpandedContent: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.sm, paddingBottom: SPACING.xs },
  filterChipWrap: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: SPACING.sm },
  filterChip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: { backgroundColor: `${colors.primary}25`, borderColor: colors.primary },
  filterChipText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  filterChipTextActive: { color: colors.primary },
  // Toolbar actions are bare glyphs with a 44px target; the chosen one shows by its emerald glyph.
  filterToggle: { width: 44, height: 44, margin: -3, alignItems: 'center' as const, justifyContent: 'center' as const }, // balance-ok: 44pt touch frame pulled back
  filterToggleActive: {},
  // Bars of three lengths turned on their side: the usual sort mark.
  sortGlyph: { transform: [{ rotate: '90deg' }, { scaleX: -1 }] },
  filterDot: {
    position: 'absolute' as const,
    top: 6, // balance-ok: optical dot offset
    right: 6, // balance-ok: optical dot offset
    width: 6,
    height: 6,
    borderRadius: RADIUS.full,
    backgroundColor: colors.primary,
  },
});

const createTextModelsStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  modelInfoCard: {
    // The same edges as the engine switch and the sizes under it.
    marginHorizontal: SPACING.xl,
    marginTop: SPACING.md,
    marginBottom: SPACING.md,
    padding: SPACING.md,
    borderRadius: SPACING.sm,
    borderWidth: 1,
    borderColor: colors.border,
    shadowOpacity: 0,
    elevation: 0,
  },
  authorRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.xs,
    gap: SPACING.sm,
  },
  modelAuthor: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  credibilityBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
    gap: SPACING.xs,
  },
  credibilityIcon: { ...TYPOGRAPHY.label },
  credibilityText: { ...TYPOGRAPHY.meta },
  modelDescription: { ...TYPOGRAPHY.bodySmall, color: colors.text, marginBottom: SPACING.xs },
  modelStats: { flexDirection: 'row' as const, gap: SPACING.lg },
  statText: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted },
  sectionTitle: { ...TYPOGRAPHY.h3, color: colors.text, paddingHorizontal: SPACING.xl, marginBottom: SPACING.xs },
  sectionSubtitle: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.lg,
  },
  sizesHeading: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.sm, paddingHorizontal: SPACING.xl, marginBottom: SPACING.xs },
  sizesTitle: { ...TYPOGRAPHY.h3, color: colors.text },
  allSizes: { minHeight: 44, justifyContent: 'center' as const, paddingHorizontal: SPACING.md, marginBottom: SPACING.lg },
  allSizesText: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  modelSource: { ...TYPOGRAPHY.meta, color: colors.textMuted, textAlign: 'center' as const, marginHorizontal: SPACING.xl, marginTop: SPACING.md },
  // The same kicker as "For this phone" above it: one section-label style on the tab.
  recommendedTitle: { ...TYPOGRAPHY.label, textTransform: 'uppercase' as const, letterSpacing: TRACKING.label, color: colors.textMuted, marginBottom: SPACING.sm },
});

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  ...createBaseStyles(colors, shadows),
  ...createFilterStyles(colors, shadows),
  ...createTextModelsStyles(colors, shadows),
  ...createImageModelsStyles(colors, shadows),
});
