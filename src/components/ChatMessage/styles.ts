import { StyleSheet } from 'react-native';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { TYPOGRAPHY, SPACING, FONTS, RADIUS, TRACKING } from '../../constants';
import { cardSurface } from '../../theme/surface';

/**
 * How wide a message is allowed to be, as ONE number.
 *
 * A tool row belongs to the bubble above it, so it has to end where that bubble ends - a row that
 * stretched the full screen put its chevron past the bubble's right edge, which read as the row
 * belonging to the screen rather than to the message. This lived as a repeated '85%' in four
 * places, so the row and the bubble could drift apart silently.
 */
const MESSAGE_MAX_WIDTH = '85%' as const;

const createBubbleStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: {
    marginVertical: SPACING.sm,
    // The screen's 24 pt gutter, so replies line up with the header above them.
    paddingHorizontal: SPACING.xl,
  },
  userContainer: {
    alignItems: 'flex-end' as const,
  },
  assistantContainer: {
    alignItems: 'flex-start' as const,
  },
  systemInfoContainer: {
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    alignItems: 'center' as const,
  },
  systemInfoText: {
    ...TYPOGRAPHY.meta,
    fontFamily: FONTS.mono,
    color: colors.textMuted,
    textAlign: 'center' as const,
  },
  // A tool-call reply's content column — matches the assistant bubble width (85%) + left alignment
  // so the thinking box, pre-text, and tool cards line up with every other AI message.
  toolCallReplyContent: {
    width: MESSAGE_MAX_WIDTH,
    alignSelf: 'flex-start' as const,
  },
  videoMessage: {
    width: MESSAGE_MAX_WIDTH,
    alignSelf: 'flex-start' as const,
  },
  toolCallPreText: {
    alignSelf: 'flex-start' as const,
    paddingBottom: SPACING.sm,
    width: '100%' as any,
  },
  /**
   * ONE rhythm for every tool row, whatever produced it.
   *
   * A requested call, a synced artifact and a finished result are the same thing at three moments,
   * so they get the same container: one row per container, the same 8px above and below, left
   * aligned in the assistant column. They used to disagree. A turn's requested calls were grouped
   * N-to-a-container at 2px apart, centred and inset 16px INSIDE the 85% assistant column, while a
   * result stood alone, centred and inset 16px from the SCREEN - two left edges and two gaps, which
   * read as tool calls nested inside one another and as rows bunching mid-stream.
   */
  toolRow: {
    // No maxWidth here. The parent column (toolCallReplyContent) is ALREADY the bubble's width, so
    // capping the row at 85% again applied the same 85% twice: the row ended ~13% short of the
    // bubble above it and its chevron stopped mid-bubble instead of at the bubble's right edge.
    // Stretching to the column is what makes the row end exactly where its message ends.
    alignSelf: 'stretch' as const,
    alignItems: 'flex-start' as const,
    paddingVertical: SPACING.xs,
  },
  messageFooterRow: {
    paddingVertical: SPACING.xs,
    width: MESSAGE_MAX_WIDTH,
    alignSelf: 'flex-start' as const,
  },
  // The footer's two toggles stack, 8 pt apart. 44 pt frames there made a 123 pt footer under an
  // 81 pt reply (hand test 41), so each is a 28 pt frame pulled back 4 pt: the frames meet, the
  // footer stays quiet, and the target clears the 24 pt minimum. Their labels name them in words.
  messageFooterHeader: {
    paddingVertical: 0,
    minHeight: 28,
    // -3, not -4: at -4 the two frames met to the half point and rounded into a 1 pt overlap.
    marginVertical: -3, // balance-ok: 44pt touch frame pulled back
  },
  /**
   * The head of a call/result pair: the "Using X" row, which is always followed by the row carrying
   * that same call's duration. They are one event, so they sit closer to each other than to the next
   * call - otherwise a transcript reads as a flat list of unrelated rows at identical spacing.
   */
  toolRowPaired: {
    // Same column as toolRow, and same reason for not re-applying MESSAGE_MAX_WIDTH.
    alignSelf: 'stretch' as const,
    alignItems: 'flex-start' as const,
    paddingTop: SPACING.xs,
    paddingBottom: 0,
  },
  /**
   * The gutter a standalone tool-result message sits in: the same left edge as `container`, and
   * deliberately NO vertical margin. `container` carries `marginVertical: 8`, which on top of the
   * row's own 8px padding would space two results 32px apart while the requested calls inside one
   * assistant turn sat at 16px - the same unequal rhythm, reintroduced from the other side.
   */
  toolMessageRow: {
    paddingHorizontal: SPACING.xl,
    alignItems: 'flex-start' as const,
  },
  toolStatusRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    alignSelf: 'stretch' as const,
    gap: SPACING.sm,
    paddingVertical: SPACING.xxs,
  },
  toolStatusText: {
    ...TYPOGRAPHY.code,
    color: colors.textMuted,
    flex: 1,
  },
  // On the label's first line, not centred on a label that wraps (design doc principle 6).
  toolStatusIcon: { alignSelf: 'flex-start' as const, marginTop: SPACING.xxs },
  toolStatusTextCompact: {
    flex: 0,
    flexShrink: 1,
  },
  toolDetailContainer: {
    marginTop: SPACING.sm,
    paddingTop: SPACING.sm,
    paddingHorizontal: SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    alignSelf: 'stretch' as const,
    width: '100%' as const,
    overflow: 'hidden' as const,
  },
  toolDetailText: {
    ...TYPOGRAPHY.code,
    color: colors.textSecondary,
  },
  bubble: {
    maxWidth: MESSAGE_MAX_WIDTH,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
  },
  bubbleWithAttachments: {
    paddingHorizontal: SPACING.sm,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.md,
  },
  // Your message is a quiet raised surface with a faint emerald edge; emerald stays the light source,
  // not a block on every message.
  // A quiet tile with a hairline: emerald is for what is in use, not for your own words.
  userBubble: {
    backgroundColor: colors.surfaceLight,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    borderBottomRightRadius: RADIUS.sm,
  },
  // The answer sits on the surface, like text on a page, not in a box.
  // No box, so no inset: a reply's text starts on the 24 pt gutter, level with the header and meta row.
  assistantBubble: {
    backgroundColor: 'transparent',
    paddingHorizontal: 0,
    minWidth: '85%' as const,
  },
  attachmentsContainer: {
    // Stack attachments vertically (voice note on top, image below) instead of side-by-side —
    // a voice-note + image message rendered in a row looked broken (device 2026-07-14).
    flexDirection: 'column' as const,
    gap: SPACING.xs,
    marginBottom: SPACING.sm,
  },
  attachmentWrapper: {
    borderRadius: RADIUS.lg,
    overflow: 'hidden' as const,
  },
  documentBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
  },
  audioBadge: {
    flexDirection: 'column' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
    maxWidth: 260,
  },
  audioBadgeHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
  },
  documentBadgeUser: {
    backgroundColor: 'rgba(0, 0, 0, 0.15)',
  },
  documentBadgeAssistant: {
    backgroundColor: colors.surfaceLight,
  },
  documentBadgeText: {
    ...TYPOGRAPHY.code,
    fontWeight: '500' as const,
    maxWidth: 140,
  },
  documentBadgeTextUser: {
    color: colors.textSecondary,
  },
  documentBadgeTextAssistant: {
    color: colors.text,
  },
  documentBadgeSize: {
    ...TYPOGRAPHY.label,
  },
  documentBadgeSizeUser: {
    color: 'rgba(0, 0, 0, 0.4)',
  },
  documentBadgeSizeAssistant: {
    color: colors.textMuted,
  },
  attachmentImage: {
    // Full width of the bubble, with the height following the picture's own shape. A fixed 140 square
    // left a band of empty bubble beside every image, and cropped anything that was not square.
    // The ratio comes from the attachment, because only it knows its shape.
    width: '100%' as const,
    borderRadius: RADIUS.lg,
  },
});

const createThinkingStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  text: {
    ...TYPOGRAPHY.body,
    paddingHorizontal: 0,
  },
  userText: {
    color: colors.text,
    fontWeight: '400' as const,
  },
  assistantText: {
    color: colors.text,
    fontWeight: '400' as const,
  },
  cursor: {
    color: colors.primary,
    fontWeight: '300' as const,
  },
  thinkingContainer: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.xs,
  },
  thinkingDots: {
    flexDirection: 'row' as const,
    marginRight: SPACING.sm,
  },
  thinkingDot: {
    width: 8,
    height: 8,
    borderRadius: RADIUS.full,
    backgroundColor: colors.primary,
    marginHorizontal: SPACING.xxs,
  },
  thinkingText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
    fontStyle: 'italic' as const,
  },
  // A plain row, as on Desktop: no card. The reasoning, when open, hangs off a hairline on its left.
  thinkingBlock: {
    marginBottom: SPACING.sm,
    width: '100%' as const,
  },
  thinkingSpinner: { transform: [{ scale: 0.7 }] },
  /** Full-width ThinkingBlock when rendered outside a message bubble (e.g. ToolCallWithThinking).
   *  Uses alignSelf:'stretch' (NOT a percentage width) because the parent systemInfoContainer
   *  centers its children (alignItems:'center'); a percentage width + alignSelf there fails to
   *  resolve on iOS and the COLLAPSED block falls back to content width — a tiny square with no
   *  visible preview. Stretch fills the parent width in both collapsed and expanded states. */
  thinkingBlockWrapper: {
    alignSelf: 'stretch' as const,
    // The same padding a tool row carries, so a thinking block joins the same rhythm instead of
    // sitting flush against the row above it.
    paddingVertical: SPACING.xs,
  },
  thinkingHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    alignSelf: 'flex-start' as const,
    minHeight: 32,
    gap: SPACING.sm,
  },
  thinkingHeaderIconBox: {
    width: 20,
    height: 20,
    borderRadius: RADIUS.sm,
    backgroundColor: `${colors.primary}30`,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  thinkingHeaderIconText: {
    ...TYPOGRAPHY.label,
    fontWeight: '500' as const,
    color: colors.primary,
  },
  thinkingHeaderTextContainer: {
    flex: 1,
    marginRight: SPACING.xs,
  },
  thinkingHeaderText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    fontWeight: '500' as const,
  },
  thinkingPreview: {
    marginTop: SPACING.sm,
    opacity: 0.8,
  },
  thinkingPreviewText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
  },
  thinkingToggle: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  thinkingBlockText: {
    ...TYPOGRAPHY.h3,
    color: colors.textSecondary,
    padding: SPACING.sm,
    paddingTop: 0,
    fontStyle: 'italic' as const,
  },
  // The reasoning is secondary: one step smaller (13) and one tone quieter than the answer, set in a
  // little from the left. No rule down its side: a left stripe reads as decoration (ui-balance §4).
  thinkingBlockContent: {
    paddingLeft: SPACING.md,
    marginLeft: SPACING.xs,
    marginTop: SPACING.xxs,
  },
  streamingThinkingHint: {
    marginTop: SPACING.sm,
  },
  metaRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginTop: SPACING.sm,
    // Speak and Message actions reach 10 pt below this row (44 pt frames, pulled back); this keeps
    // them clear of the footer toggles under it (hand test 42: 11 pt overlap).
    marginBottom: SPACING.md,
    // On the message's own edge (the container carries the 24 pt gutter), not 8 pt inside it.
    gap: SPACING.sm,
  },
  timestamp: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  generationTime: {
    ...TYPOGRAPHY.meta,
    fontWeight: '400' as const,
    // Quiet metadata, not emerald: colour never carries information (brand).
    color: colors.textMuted,
  },
  // A 44 pt frame around the ••• glyph, pulled back so the meta row keeps its height.
  // Pulled back vertically only (sideways 4 pt): its neighbour Speak is a 44 pt frame too, and
  // side-by-side negative margins made the two overlap (hand test 40).
  actionHint: {
    minWidth: 44,
    minHeight: 44,
    marginVertical: -10, // balance-ok: 44pt touch frame pulled back
    marginHorizontal: -4,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  actionHintText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    letterSpacing: TRACKING.wider,
  },
  generationMetaRow: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
  },
  // Details in the time row: a 44 pt target that sits in the row's line height.
  detailsToggle: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    minWidth: 44,
    minHeight: 44,
    marginVertical: -10, // balance-ok: 44pt touch frame pulled back
    marginHorizontal: -10, // balance-ok: 44pt touch frame pulled back
  },
  // A quiet surface, so the dot lattice does not run through the Mono line (hand test 66).
  turnDetails: {
    ...cardSurface(colors),
    width: MESSAGE_MAX_WIDTH,
    alignSelf: 'flex-start' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  // Details reads as a sentence, so Geist, not the Mono of a data cell (hand test 69).
  turnDetailsText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
  },
  generationMetaContainer: {
    alignSelf: 'stretch' as const,
    marginTop: 0,
  },
  generationMetaText: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    flexShrink: 1,
  },
  generationMetaSep: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    opacity: 0.5,
  },
});

const createActionStyles = (colors: ThemeColors) => ({
  actionSheetContent: {
    paddingHorizontal: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  actionSheetItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.sm,
    gap: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  actionSheetText: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  editSheetContent: {
    paddingHorizontal: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  editInput: {
    ...TYPOGRAPHY.body,
    fontFamily: FONTS.mono,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: SPACING.md,
    color: colors.text,
    minHeight: 100,
    maxHeight: 300,
    textAlignVertical: 'top' as const,
  },
  editActions: {
    flexDirection: 'row' as const,
    gap: SPACING.sm,
    marginTop: SPACING.lg,
  },
  editButton: {
    flex: 1,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.sm,
    alignItems: 'center' as const,
    borderWidth: 1,
  },
  editButtonCancel: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
  },
  editButtonSave: {
    backgroundColor: 'transparent' as const,
    borderColor: colors.primary,
  },
  editButtonText: {
    ...TYPOGRAPHY.label,
    fontFamily: FONTS.mono,
    color: colors.textSecondary,
    letterSpacing: TRACKING.wider,
  },
  editButtonTextSave: {
    color: colors.primary,
    fontWeight: '500' as const,
  },
});

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  ...createBubbleStyles(colors, shadows),
  ...createThinkingStyles(colors, shadows),
  ...createActionStyles(colors),
});
