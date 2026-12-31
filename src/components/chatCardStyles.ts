import type { ThemeColors } from '../theme';
import { cardSurface } from '../theme/surface';
import { TYPOGRAPHY, SPACING } from '../constants';

/**
 * The look every card above the chat box shares: the app's card surface, on the chat box's own margins, so their
 * edges line up. `actions` fills the width: one button spans it, two share it, and long labels stack.
 */
export const chatCardStyles = (colors: ThemeColors) => ({
  card: { ...cardSurface(colors), marginHorizontal: SPACING.xl, marginBottom: SPACING.sm, padding: SPACING.lg },
  headerRow: { flexDirection: 'row' as const, alignItems: 'center' as const, marginBottom: SPACING.xs },
  leadIcon: { marginRight: SPACING.sm },
  title: { ...TYPOGRAPHY.h3, color: colors.text, flex: 1 },
  actions: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: SPACING.sm, marginTop: SPACING.md },
  // Two buttons share the row evenly; one fills it.
  action: { flexGrow: 1, flexBasis: '40%' as const },
});
