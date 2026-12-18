import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, RADIUS, SPACING } from '../../constants';

export const createRemoteStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  // Remote tab styles
  addButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.primary,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.xl,
    borderRadius: RADIUS.lg,
    marginTop: SPACING.lg,
    gap: SPACING.sm,
  },
  addButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.background,
    fontWeight: '500' as const,
  },
  addServerButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.lg,
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  addServerButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.primary,
    fontWeight: '500' as const,
  },
  remoteModelsContainer: {
    marginTop: SPACING.sm,
    marginLeft: SPACING.lg,
    paddingLeft: SPACING.md,
    borderLeftWidth: 2,
    borderLeftColor: colors.surfaceLight,
  },
  remoteModelItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    paddingVertical: SPACING.sm,
  },
  remoteModelName: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    flex: 1,
  },
  capabilityBadges: {
    flexDirection: 'row' as const,
    gap: SPACING.xs,
  },
  capabilityBadge: {
    width: 20,
    height: 20,
    borderRadius: RADIUS.full,
    backgroundColor: colors.surfaceLight,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  moreModelsText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginTop: SPACING.xs,
  },
  statusText: {
    ...TYPOGRAPHY.bodySmall,
    fontWeight: '500' as const,
  },
  sectionSubTitle: {
    // Vertical spacing lives on the wrapping sectionHeaderRow (which also holds the icon).
    // Duplicating margins here pushed the text down relative to the icon inside the row —
    // the iOS "misplaced header" bug. The row owns the spacing now.
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
  },
  sectionHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    marginTop: SPACING.lg,
    marginBottom: SPACING.sm,
  },
  remoteBadge: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.warning,
  },
  modelItemSelectedRemote: {
    backgroundColor: `${colors.warning}10`,
    borderWidth: 1,
    borderColor: colors.warning,
  },
  modelNameSelectedRemote: {
    color: colors.warning,
  },
  checkmarkRemote: {
    width: 28,
    height: 28,
    borderRadius: RADIUS.full,
    backgroundColor: colors.warning,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  toolBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: `${colors.warning}20`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.sm,
    gap: SPACING.xs,
  },
  thinkingBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: '#8B5CF620',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.sm,
    gap: SPACING.xs,
  },
  thinkingBadgeText: {
    ...TYPOGRAPHY.captionSmall,
    color: '#8B5CF6',
  },
  switchModelRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    marginBottom: SPACING.xs,
  },
  addServerInline: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingVertical: SPACING.xs,
    paddingLeft: SPACING.sm,
  },
  addServerInlineText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.primary,
  },
});
