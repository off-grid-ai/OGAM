import { StyleSheet } from 'react-native';
import { listRowStyle } from '../../components/ListGroup';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS, TRACKING } from '../../constants';
const createLayoutStyles = (colors: ThemeColors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollView: {
    flex: 1,
  },
  // brand Mobile profile: standard screen padding is 24px.
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xxl,
    gap: SPACING.xs,
  },
  // The phone's one stack: the same gap the content uses between its sections.
  stack: {
    gap: SPACING.xs,
  },
  // Wide: two columns side by side that share the window; the side column holds your places.
  wideColumns: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: SPACING.xl,
  },
  wideMain: {
    flex: 3,
    minWidth: 0,
    gap: SPACING.xs,
  },
  wideSide: {
    flex: 2,
    minWidth: 0,
    gap: SPACING.xs,
  },
  header: {
    gap: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  // The gap covers the crown's -4 pt pulled-back frame, so neighbours meet but never overlap.
  // The icons centre on the title's line, and the crown's glyph ends where New chat ends below it, so
  // the header's right edge is one line (screen review: the icons sat inset and high).
  headerActions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    alignSelf: 'center' as const,
    gap: SPACING.xs,
    marginRight: -9, // balance-ok: 44pt touch frame pulled back
  },
  // A compact pill that sits level with the title, not a slab that outweighs it (Mac, 2026-11-06).
  newChatButton: { paddingVertical: SPACING.sm, paddingHorizontal: SPACING.md },
  // The website's lockup: the mark is the larger part and the gap is a third of it. 32 pt sat below
  // the 30 pt title and read small (Mac, 2026-11-08); the file is 192 px so it stays sharp at 3x.
  brand: { flex: 1, flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.md },
  appLogo: { width: 44, height: 44 },
  promiseRow: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, gap: SPACING.md },
  crownButton: {
    width: 44,
    height: 44,
    margin: -4,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  titleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: SPACING.md,
  },
  titleText: {
    flex: 1,
    gap: SPACING.xxs,
  },
  // Home is the app's front door, so its name is the large title (h1), as desktop's Home page header.
  // h1 (24 pt) at a regular weight: 300 read thin beside the pill (Mac, 2026-11-06), and a hand-sized
  // 30 read too big (Mac, 2026-11-30).
  title: {
    ...TYPOGRAPHY.h1,
    fontWeight: '400' as const,
    color: colors.text,
    flexShrink: 1,
  },
  subtitle: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    flexShrink: 1,
  },
});
const createModelCardStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  modelsRow: {
    flexDirection: 'row' as const,
    gap: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  modelCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    ...shadows.small,
  },
  modelCardHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  modelCardLabel: {
    ...TYPOGRAPHY.labelSmall,
    flex: 1,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
  },
  modelCardName: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
    flex: 1,
  },
  modelCardNameRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  remoteBadge: {
    backgroundColor: colors.surfaceLight,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACING.xs,
    paddingVertical: SPACING.xxs,
  },
  modelCardMeta: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginTop: SPACING.xs,
  },
  modelCardEmpty: {
    ...TYPOGRAPHY.h3,
    color: colors.textMuted,
  },
  modelCardLoading: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.primary,
    marginTop: SPACING.xxs,
  },
  ejectAllButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.sm,
    paddingVertical: SPACING.md,
    marginBottom: SPACING.lg,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  ejectAllText: {
    ...TYPOGRAPHY.body,
    color: colors.error,
    fontWeight: '500' as const,
  },
});
const createSectionStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  linksGroup: {
    marginBottom: SPACING.md,
  },
  galleryCard: {
    ...listRowStyle,
    gap: SPACING.md,
  },
  galleryCardInfo: {
    flex: 1,
  },
  // The same weight as the Clipboard and Sync rows above it (brand: 400; hand test 80).
  galleryCardTitle: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  galleryCardMeta: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  desktopCard: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    // A hairline, not an emerald frame: New chat is Home's one accent (ui-balance §3).
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    gap: SPACING.sm,
    ...shadows.small,
  },
  desktopCardHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  desktopCardTitle: {
    ...TYPOGRAPHY.body,
    fontWeight: '500' as const,
    color: colors.text,
    flex: 1,
  },
  // A quiet label, like PRO on the feature cards.
  desktopBadge: {},
  desktopBadgeText: {
    ...TYPOGRAPHY.metaSmall,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wide,
  },
  desktopCardBody: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
  desktopCardCtaRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
  },
  desktopCardCta: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  desktopCardCtaText: {
    ...TYPOGRAPHY.bodySmall,
    fontWeight: '500' as const,
    color: colors.primary,
  },
  desktopCardCopy: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  desktopCardCopyText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
  supportCard: {
    ...listRowStyle,
    gap: SPACING.md,
  },
  supportTitle: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
    flex: 1,
  },
  supportDescription: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
  setupCard: {
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    marginBottom: SPACING.md,
    gap: SPACING.sm,
  },
  setupActions: {
    flexDirection: 'row' as const,
    // In a narrow side column the second button goes under the first, not out of the card.
    flexWrap: 'wrap' as const,
    justifyContent: 'center' as const,
    gap: SPACING.sm,
  },
  setupText: {
    ...TYPOGRAPHY.body,
    color: colors.textMuted,
    textAlign: 'center' as const,
  },
  section: {
    marginBottom: SPACING.md,
  },
  sectionHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.sm + SPACING.xs,
  },
  sectionTitle: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
  },
  seeAll: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  // A row in the Recent ListGroup: flat, the group draws the surface and the hairlines.
  // Glass like every card: the row sits in a ListGroup, so it draws no fill of its own.
  // One line per chat: the title and a quiet time, 44 pt tall.
  conversationItem: {
    ...listRowStyle,
    gap: SPACING.sm,
    minHeight: 44,
    paddingVertical: SPACING.sm,
  },
  conversationTitle: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    flex: 1,
  },
  conversationMeta: {
    ...TYPOGRAPHY.metaSmall,
    color: colors.textMuted,
  },
  statsRow: {
    flexDirection: 'row' as const,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    ...shadows.small,
  },
  statItem: {
    flex: 1,
    alignItems: 'center' as const,
  },
  statValue: {
    ...TYPOGRAPHY.display,
    color: colors.text,
  },
  statLabel: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.textMuted,
    marginTop: SPACING.xs,
    textTransform: 'uppercase' as const,
  },
  statDivider: {
    width: 1,
    backgroundColor: colors.border,
  },
});
const createPickerStyles = (colors: ThemeColors) => ({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end' as const,
  },
  modalContent: {
    backgroundColor: colors.background,
    borderTopLeftRadius: RADIUS.xxl,
    borderTopRightRadius: RADIUS.xxl,
    maxHeight: '70%' as const,
  },
  modalHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    padding: SPACING.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modalTitle: {
    ...TYPOGRAPHY.h2,
    color: colors.text,
  },
  modalScroll: {
    padding: SPACING.lg,
  },
  pickerItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
  },
  pickerItemActive: {
    backgroundColor: colors.surfaceLight,
  },
  pickerItemInfo: {
    flex: 1,
  },
  pickerItemName: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  pickerItemMeta: {
    ...TYPOGRAPHY.h3,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  pickerItemMemory: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  pickerItemMemoryWarning: {
    color: colors.warning,
  },
  pickerItemWarning: {
    borderWidth: 1,
    borderColor: colors.warning,
  },
  unloadButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: colors.border,
    gap: SPACING.sm,
  },
  unloadButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.error,
  },
  emptyPicker: {
    alignItems: 'center' as const,
    padding: SPACING.xl,
    gap: SPACING.md,
  },
  emptyPickerText: {
    ...TYPOGRAPHY.body,
    color: colors.textMuted,
  },
  sectionLabel: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
  },
  browseMoreButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: SPACING.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: SPACING.sm,
  },
  browseMoreText: {
    ...TYPOGRAPHY.body,
    color: colors.textMuted,
  },
});
export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  ...createLayoutStyles(colors),
  ...createModelCardStyles(colors, shadows),
  ...createSectionStyles(colors, shadows),
  ...createPickerStyles(colors),
});
