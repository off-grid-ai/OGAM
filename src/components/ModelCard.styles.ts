import type { ThemeColors, ThemeShadows } from '../theme';
import { cardSurface } from '../theme/surface';
import { FONTS, SPACING, TYPOGRAPHY, RADIUS } from '../constants';

export const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  // The one card surface (brand: translucent over the field, hairline edge), not its own shadowed box.
  card: {
    ...cardSurface(colors),
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  cardDense: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.md,
    marginTop: 0,
    marginBottom: SPACING.md,
    borderRadius: SPACING.sm,
    borderWidth: 1,
    borderColor: colors.border,
    shadowOpacity: 0,
    elevation: 0,
  },
  denseTitleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  denseName: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    flexShrink: 1,
  },
  downloadedLabel: { ...TYPOGRAPHY.metaSmall, fontFamily: FONTS.mono, color: colors.textMuted },
  // In use, in words: the one emerald on the row.
  // The same face and case as On phone beside it; emerald is the one accent for the model in use.
  denseInUse: {
    ...TYPOGRAPHY.metaSmall,
    fontFamily: FONTS.mono,
    color: colors.primary,
  },
  denseSourceGroup: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    maxWidth: '45%' as const,
  },
  denseSource: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.textMuted,
    flexShrink: 1,
  },
  denseDescription: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginTop: SPACING.xs,
  },
  denseMeta: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  capabilityRow: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: SPACING.xs,
  },
  // One line: facts then what it can do. Wrapping made one row three lines among two-line rows
  // (hand test 84); a label that does not fit is left out whole (denseBadges).
  denseMetaRow: {
    flexDirection: 'row' as const,
    flexWrap: 'nowrap' as const,
    overflow: 'hidden' as const,
    alignItems: 'center' as const,
    columnGap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  denseBadges: {
    flexShrink: 1,
    overflow: 'hidden' as const,
  },
  capabilityText: {
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
  },
  // What a model can do, as a glyph and a word: labels on the row, not boxes on it.
  capabilityBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingVertical: SPACING.xxs,
  },
  authorTag: {
    paddingVertical: SPACING.xxs,
    flexShrink: 0,
  },
  authorTagText: {
    ...TYPOGRAPHY.metaSmall,
    color: colors.textSecondary,
  },
  // In use is said once, in words on the row. A green fill as well marked it twice (screen review).
  cardActive: {},
  cardIncompatible: {
    opacity: 0.6,
  },
  header: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'flex-start' as const,
    marginBottom: SPACING.sm,
  },
  headerCompact: {
    marginBottom: SPACING.xs,
  },
  titleContainer: {
    flex: 1,
  },
  name: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
  },
  author: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
  authorRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginTop: SPACING.xs,
    marginBottom: SPACING.sm,
    gap: SPACING.sm,
  },
  credibilityBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.md,
    gap: SPACING.xs,
  },
  credibilityIcon: {
    ...TYPOGRAPHY.label,
  },
  credibilityText: {
    ...TYPOGRAPHY.meta,
  },
  activeBadge: {
    backgroundColor: colors.primary,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
  },
  activeBadgeText: {
    ...TYPOGRAPHY.meta,
    color: colors.text,
  },
  description: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginBottom: SPACING.md,
  },
  cardRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    marginTop: SPACING.xxs,
  },
  cardRowDense: {
    alignItems: 'center' as const,
    marginTop: 0,
    gap: SPACING.sm,
  },
  cardContent: {
    flex: 1,
  },
  infoRow: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: SPACING.sm,
  },
  infoBadge: {
    backgroundColor: colors.surfaceLight,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
  },
  sizeBadge: {
    backgroundColor: `${colors.primary}20`,
  },
  infoText: {
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
  },
  recommendedBadge: {
    backgroundColor: `${colors.info}30`,
  },
  recommendedText: {
    color: colors.info,
  },
  recommendedPill: {
    backgroundColor: colors.primary,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.md,
  },
  recommendedPillText: {
    ...TYPOGRAPHY.metaSmall,
    color: colors.surface,
  },
  // GPU/NPU capability badge — emerald accent to signal hardware acceleration.
  accelBadge: {
    backgroundColor: `${colors.primary}20`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
  },
  accelBadgeText: {
    ...TYPOGRAPHY.meta,
    color: colors.primary,
  },
  warningBadge: {
    backgroundColor: `${colors.warning}30`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
  },
  warningText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.warning,
  },
  visionBadge: {
    backgroundColor: `${colors.info}30`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
  },
  visionText: {
    ...TYPOGRAPHY.meta,
    color: colors.info,
  },
  codeBadge: {
    backgroundColor: `${colors.warning}30`,
  },
  codeText: {
    ...TYPOGRAPHY.meta,
    color: colors.warning,
  },
  statsRow: {
    flexDirection: 'row' as const,
    gap: SPACING.lg,
    marginBottom: SPACING.md,
  },
  statsText: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  progressSection: {
    marginTop: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  progressTransferRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  progressActions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
  },
  progressContainer: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
  },
  progressBar: {
    // Fills the line beside its % and actions. The track uses the border tone: surfaceLight vanished
    // on the glass card, so 0% read as an empty gap.
    flex: 1,
    height: 8,
    backgroundColor: colors.border,
    borderRadius: RADIUS.sm,
    overflow: 'hidden' as const,
  },
  // Under-bar caption: bytes on the left, % / "Queued" on the right.
  progressCaption: {
    marginTop: SPACING.xs,
  },
  progressFill: {
    height: '100%' as const,
    backgroundColor: colors.primary,
    borderRadius: RADIUS.sm,
  },
  progressLabelRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
  },
  progressText: {
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
    textAlign: 'right' as const,
  },
  queuedText: {
    color: colors.textMuted,
  },
  progressBytesText: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    flexShrink: 1,
  },
  // A 44 pt frame (it was 36), pulled back 4 pt each side so the row keeps its height.
  iconButton: {
    width: 44,
    height: 44,
    margin: -4,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
  },
  failedSection: {
    marginTop: SPACING.sm,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
  },
  failedDetails: {
    flex: 1,
  },
  failedProgressFill: {
    height: '100%' as const,
    backgroundColor: colors.error,
    borderRadius: RADIUS.sm,
  },
  failedProgressCaption: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginTop: SPACING.xs,
  },
  failedMessageRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    marginTop: SPACING.sm,
    marginBottom: SPACING.md,
  },
  failedMessageText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.error,
    flex: 1,
  },
  failedActionsRow: {
    flexDirection: 'row' as const,
    gap: SPACING.sm,
    alignItems: 'center' as const,
  },
});
