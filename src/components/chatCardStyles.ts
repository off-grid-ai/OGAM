import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';

/** The look every card shown in a chat shares: the frame, its header row, lead icon and title. */
export const chatCardStyles = (colors: ThemeColors) => ({
  card: {
    marginHorizontal: SPACING.md, marginBottom: SPACING.sm, padding: SPACING.md,
    borderRadius: RADIUS.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
  },
  headerRow: { flexDirection: 'row' as const, alignItems: 'center' as const, marginBottom: SPACING.xs },
  leadIcon: { marginRight: SPACING.xs },
  title: { ...TYPOGRAPHY.h3, color: colors.text, flex: 1 },
});
