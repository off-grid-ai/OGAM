import type { ThemeColors, ThemeShadows } from '../../theme/palettes';
import { RADIUS, SPACING, TYPOGRAPHY } from '../../constants';

export function createStyles(_colors: ThemeColors, _shadows: ThemeShadows) {
  const colors = _colors;
  return {
    container: {
      flex: 1 as const,
    },
    header: {
      flexDirection: 'row' as const,
      justifyContent: 'space-between' as const,
      alignItems: 'center' as const,
      paddingHorizontal: SPACING.lg,
      paddingVertical: SPACING.md,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    title: {
      ...TYPOGRAPHY.h2,
      fontWeight: '500' as const,
      color: colors.text,
    },
    subtitle: {
      ...TYPOGRAPHY.caption,
      color: colors.textSecondary,
      marginTop: SPACING.xs,
    },
    headerSpacer: {
      width: 24,
      height: 24,
    },
    actionBar: {
      flexDirection: 'row' as const,
      flexWrap: 'wrap' as const,
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.md,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: SPACING.sm,
    },
    actionButton: {
      minWidth: 88,
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.sm,
      backgroundColor: colors.surface,
      borderRadius: RADIUS.md,
      gap: SPACING.xs,
    },
    filterSelected: {
      borderWidth: 1,
      borderColor: colors.primary,
    },
    actionIcon: {
      marginRight: SPACING.xs,
    },
    actionButtonText: {
      ...TYPOGRAPHY.bodySmall,
      fontWeight: '500' as const,
      color: colors.primary,
    },
    copyStatusRow: {
      paddingHorizontal: SPACING.md,
      paddingBottom: SPACING.sm,
    },
    copyStatusText: {
      ...TYPOGRAPHY.caption,
      color: colors.textSecondary,
    },
    listContent: {
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.md,
    },
    logEntry: {
      flexDirection: 'row' as const,
      alignItems: 'flex-start' as const,
      paddingVertical: SPACING.sm,
      paddingHorizontal: SPACING.md,
      marginBottom: SPACING.sm,
      backgroundColor: colors.surface,
      borderRadius: RADIUS.sm,
      gap: SPACING.sm,
    },
    logTime: {
      ...TYPOGRAPHY.code,
      color: colors.textSecondary,
      minWidth: 80,
    },
    logLevel: {
      ...TYPOGRAPHY.code,
      fontWeight: '500' as const,
      minWidth: 54,
    },
    logMessage: {
      ...TYPOGRAPHY.code,
      flex: 1 as const,
    },
    emptyContainer: {
      flex: 1 as const,
      justifyContent: 'center' as const,
      alignItems: 'center' as const,
    },
    emptyText: {
      ...TYPOGRAPHY.body,
      color: colors.textSecondary,
    },
  };
}
