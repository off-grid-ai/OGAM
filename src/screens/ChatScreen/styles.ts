import { StyleSheet } from 'react-native';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../../constants';
import { createImageStyles } from './stylesImage';
import { headerSurface } from '../../components/ScreenHeader';

const createLayoutStyles = (colors: ThemeColors) => ({
  container: { flex: 1, backgroundColor: colors.background },
  keyboardView: { flex: 1 },
  messageList: { paddingVertical: SPACING.lg },
});

const createHeaderStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  header: {
    // The 24 pt gutter every other screen uses (hand test 34: chat sat at 16).
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.md,
    // A bar the messages scroll under: its own surface and edge shadow, a hairline under it.
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
    ...headerSurface(colors, shadows),
    zIndex: 10,
  },
  headerRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: SPACING.md,
  },
  // 44 pt frames pulled back by negative margins: the header keeps its look, the targets their size.
  backButton: { width: 44, height: 44, margin: -8, alignItems: 'center' as const, justifyContent: 'center' as const },
  headerLeft: { flex: 1, marginRight: SPACING.md },
  headerTitle: { ...TYPOGRAPHY.h2, color: colors.text, marginBottom: SPACING.xxs },
  headerSubtitleRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    overflow: 'hidden' as const,
    // Keep the header's measured height unchanged while giving the title and
    // controls one full spacing step of visual separation.
    transform: [{ translateY: SPACING.xs }],
  },
  headerSubtitleDivider: { ...TYPOGRAPHY.meta, color: colors.textMuted, flexShrink: 0 },
  // The project name yields, the model control does not. These two shared one row with the shrink
  // rule the wrong way round - the project refused to give ground while the model was allowed to -
  // so a long project name squeezed the model selector to nothing and the user could not see, or
  // tap, which model was loaded. The model label is fixed text ("Models") plus two small icons, so
  // it has a bounded width and can safely refuse to shrink; a project name is arbitrarily long and
  // is the thing that should truncate. `minWidth: 0` lets its Text actually ellipsize.
  headerProjectRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.xs, flexShrink: 1, minWidth: 0 },
  headerSubtitle: { ...TYPOGRAPHY.h3, color: colors.textMuted, flexShrink: 1 },
  // A 44 pt tall frame around a 16 pt line, pulled back so the subtitle row keeps its height.
  modelSelector: { flexDirection: 'row' as const, alignItems: 'center' as const, flexShrink: 0, overflow: 'hidden' as const, minHeight: 44, marginVertical: -14 }, // balance-ok: 44pt touch frame pulled back
  headerProjectTarget: { minHeight: 44, marginVertical: -14, justifyContent: 'center' as const }, // balance-ok: 44pt touch frame pulled back
  remoteIcon: { marginRight: SPACING.xs },
  modelSelectorArrow: { ...TYPOGRAPHY.meta, color: colors.textMuted, marginLeft: SPACING.xs },
  headerImageBadge: {
    width: 18,
    height: 18,
    borderRadius: RADIUS.md,
    backgroundColor: `${colors.primary}20`,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginLeft: SPACING.sm,
  },
  // The glyphs' 44 pt frames are pulled back 7 pt each side, so the gap must cover 14 pt or the
  // frames overlap (hand test 39: Voice mode over Chat settings by 9 pt).
  headerActions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.lg,
  },
  // Header actions are bare glyphs, as on desktop: no box behind them.
  iconButton: {
    width: 44,
    height: 44,
    margin: -7, // balance-ok: 44pt touch frame pulled back
    borderRadius: RADIUS.md,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
});

const createScrollStyles = (colors: ThemeColors) => ({
  scrollToBottomContainer: {
    position: 'absolute' as const,
    right: 16,
    zIndex: 10,
  },
  scrollToBottomButton: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
});

const createEmptyChatStyles = (colors: ThemeColors) => ({
  emptyChat: { flex: 1, justifyContent: 'center' as const, alignItems: 'center' as const, paddingHorizontal: SPACING.xxl },
  emptyChatIconContainer: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: SPACING.md,
  },
  emptyChatTitle: { ...TYPOGRAPHY.h2, color: colors.text, marginBottom: SPACING.sm },
  emptyChatText: { ...TYPOGRAPHY.body, color: colors.textSecondary, textAlign: 'center' as const, marginBottom: SPACING.xl },
  // Starter prompts: one quiet grouped surface, a hairline between them (ListGroup look).
  starterList: {
    alignSelf: 'stretch' as const,
    marginBottom: SPACING.lg,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden' as const,
  },
  starterChip: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
  },
  starterChipLast: { borderBottomWidth: 0 },
  starterText: { ...TYPOGRAPHY.body, color: colors.text },
  projectHint: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    marginBottom: SPACING.lg,
    gap: SPACING.sm,
  },
  projectHintText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  privacyText: { ...TYPOGRAPHY.h3, color: colors.textMuted, textAlign: 'center' as const, maxWidth: 300 },
});

const createStateScreenStyles = (colors: ThemeColors) => ({
  loadingContainer: { flex: 1, justifyContent: 'center' as const, alignItems: 'center' as const, gap: SPACING.lg, paddingHorizontal: SPACING.xl },
  loadingText: { ...TYPOGRAPHY.title,fontWeight: '500' as const, textAlign: 'center' as const, color: colors.text },
  loadingSubtext: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  loadingHint: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted, marginTop: SPACING.lg, textAlign: 'center' as const, paddingHorizontal: SPACING.xxl },
  noModelContainer: { flex: 1, justifyContent: 'center' as const, alignItems: 'center' as const, paddingHorizontal: SPACING.xxl },
  noModelIconContainer: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: SPACING.md,
  },
  noModelTitle: { ...TYPOGRAPHY.h2, color: colors.text, marginBottom: SPACING.sm },
  noModelText: { ...TYPOGRAPHY.body, color: colors.textSecondary, textAlign: 'center' as const },
  selectModelButton: {
    marginTop: SPACING.xl,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.primary,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
  },
  selectModelButtonText: { ...TYPOGRAPHY.body, color: colors.primary },
});

const createIndicatorStyles = (colors: ThemeColors) => ({
  classifyingBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  classifyingText: { ...TYPOGRAPHY.meta, color: colors.textSecondary },
  pendingSettingsBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceLight,
  },
  pendingSettingsText: { ...TYPOGRAPHY.meta, color: colors.warning, flex: 1 },
  imageProgressContainer: {
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  imageProgressCard: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: `${colors.primary}30`,
  },
  imageProgressRow: { flexDirection: 'row' as const, alignItems: 'center' as const },
  imageProgressContent: { flex: 1 },
  imageProgressHeader: { flexDirection: 'row' as const, alignItems: 'center' as const },
  imageProgressIconContainer: {
    width: 32,
    height: 32,
    borderRadius: RADIUS.md,
    backgroundColor: `${colors.primary}20`,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginRight: SPACING.xl,
  },
  imageProgressInfo: { flex: 1 },
  imageProgressTitle: { ...TYPOGRAPHY.body, fontWeight: '500' as const, color: colors.text },
  imageProgressStatus: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary, fontStyle: 'normal' as const },
  imageProgressBarContainer: { marginTop: SPACING.md },
  imageProgressBar: { height: 4, backgroundColor: colors.surfaceLight, borderRadius: RADIUS.xs, overflow: 'hidden' as const },
  imageProgressFill: { height: '100%' as const, backgroundColor: colors.primary, borderRadius: RADIUS.xs },
  imageProgressSteps: { ...TYPOGRAPHY.bodySmall, fontWeight: '500' as const, color: colors.primary, marginRight: SPACING.sm },
  imagePreview: { width: 100, height: 100, borderRadius: RADIUS.md, marginRight: SPACING.md, backgroundColor: colors.surfaceLight },
  imageStopButton: {
    width: 28,
    height: 28,
    borderRadius: RADIUS.xl,
    backgroundColor: `${colors.error}20`,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
});

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  ...createLayoutStyles(colors),
  ...createHeaderStyles(colors, shadows),
  ...createScrollStyles(colors),
  ...createEmptyChatStyles(colors),
  ...createStateScreenStyles(colors),
  ...createIndicatorStyles(colors),
  ...createImageStyles(colors, shadows),
});
