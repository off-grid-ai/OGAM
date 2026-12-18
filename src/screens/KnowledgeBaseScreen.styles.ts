import { cardSurface } from '../theme/surface';
import type { ThemeColors, ThemeShadows } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';

export const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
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
  },
  backButton: {
    padding: SPACING.xs,
    marginRight: SPACING.md,
  },
  headerCenter: {
    flex: 1,
  },
  headerTitle: {
    ...TYPOGRAPHY.h2,
    color: colors.text,
    fontWeight: '500' as const,
  },
  // A 44 pt target (it was 36), pulled back so the header keeps its height.
  addButton: {
    width: 44,
    height: 44,
    margin: -6, // balance-ok: 44pt touch frame pulled back
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  errorCard: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    gap: SPACING.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.error,
  },
  errorTextWrap: {
    flex: 1,
  },
  errorTitle: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.text,
  },
  errorMessage: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.textSecondary,
    marginTop: SPACING.xxs,
  },
  errorRetry: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: RADIUS.md,
  },
  errorRetryText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.primary,
    fontWeight: '400' as const,
  },
  centered: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: SPACING.xxl,
  },
  emptyText: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
    marginTop: SPACING.md,
  },
  emptySubtext: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    textAlign: 'center' as const,
    marginTop: SPACING.xs,
    marginBottom: SPACING.lg,
  },
  addFirstButton: {
    backgroundColor: colors.primary,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
  },
  addFirstButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.surface,
    fontWeight: '500' as const,
  },
  // The files on one glass surface, as every list (hand test 84: rows sat bare on the field).
  listContent: {
    ...cardSurface(colors),
    overflow: 'hidden' as const,
    marginHorizontal: SPACING.xl,
    marginTop: SPACING.md,
    marginBottom: SPACING.xxl,
  },
  list: {
    flex: 1,
  },
  docRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  docInfo: {
    flex: 1,
    marginRight: SPACING.sm,
  },
  docDelete: {
    padding: SPACING.sm,
    marginLeft: SPACING.sm,
  },
  // On the file name's line, not centred on a status that wraps (design doc principle 6).
  transferIcon: {
    alignSelf: 'flex-start' as const,
    marginTop: SPACING.xxs,
    marginRight: SPACING.sm,
  },
});