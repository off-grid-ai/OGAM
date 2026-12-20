import { StyleSheet } from 'react-native';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { FONTS, TYPOGRAPHY, SPACING, RADIUS } from '../../constants';
import { Platform } from 'react-native';

// 44 pt: the frame is what a screen reader and a thumb measure, not hitSlop (hand test 37).
export const PILL_ICON_SIZE = 44;
export const ANIM_DURATION_IN = 180;
export const ANIM_DURATION_OUT = 200;

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  // The bar holds one box, edge to edge: anything queued or attached above it keeps the side inset.
  // Transparent: the living field shows around the floating composer.
  container: {
    backgroundColor: 'transparent',
  },
  aboveComposer: { paddingHorizontal: SPACING.xl },
  // Attachment previews row
  // Inside the composer, above the text: room on top and right for each remove control.
  attachmentsContainer: {
    flexGrow: 0,
  },
  attachmentsContent: {
    gap: SPACING.lg,
    paddingTop: SPACING.lg,
    paddingLeft: SPACING.md,
    paddingRight: SPACING.lg,
  },
  attachmentPreview: {
    position: 'relative' as const,
    width: 56,
    height: 56,
  },
  // The picture's own corners. A photo with no background shows the composer's glass, never white.
  attachmentClip: {
    width: '100%' as const,
    height: '100%' as const,
    borderRadius: RADIUS.lg,
    overflow: 'hidden' as const,
    backgroundColor: colors.surfaceGlass,
  },
  attachmentImage: {
    width: '100%' as const,
    height: '100%' as const,
  },
  documentPreview: {
    width: '100%' as const,
    height: '100%' as const,
    backgroundColor: colors.surface,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    padding: SPACING.xs,
  },
  documentName: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textAlign: 'center' as const,
    marginTop: SPACING.xs,
  },
  documentStatus: {
    ...TYPOGRAPHY.labelSmall,
    color: colors.primary,
    textAlign: 'center' as const,
    marginTop: SPACING.xxs,
  },
  // A quiet ×: a small dark disc on the corner, in a 44 pt frame (remove loses nothing; never red).
  removeAttachment: {
    position: 'absolute' as const,
    top: -14, // balance-ok: 44pt touch frame pulled back
    right: -14, // balance-ok: 44pt touch frame pulled back
    width: 44,
    height: 44,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  removeAttachmentDisc: {
    width: 22,
    height: 22,
    borderRadius: RADIUS.full,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  // Queued messages (above input)
  queueList: {
    marginBottom: SPACING.xs,
    gap: SPACING.xxs,
  },
  queueItem: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.md,
    paddingLeft: SPACING.sm,
    gap: SPACING.xxs,
  },
  queueItemText: {
    ...TYPOGRAPHY.caption,
    flex: 1,
    color: colors.textSecondary,
  },
  queueResumeButton: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.lg,
    backgroundColor: colors.primary,
  },
  queueResumeText: {
    ...TYPOGRAPHY.code,
    fontWeight: '500' as const,
    color: colors.background,
  },
  // Queue header row
  queueRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
  },
  queueBadge: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: `${colors.primary}20`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.lg,
    gap: SPACING.xs,
    flex: 1,
  },
  queueBadgeText: {
    ...TYPOGRAPHY.code,
    fontWeight: '500' as const,
    color: colors.primary,
  },
  queuePreview: {
    ...TYPOGRAPHY.code,
    fontWeight: '300' as const,
    color: colors.textMuted,
    flex: 1,
  },
  queueClearButton: {
    padding: SPACING.xs,
  },
  // Main input row (pill + circular button)
  transcriptionNotice: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginBottom: SPACING.xs,
  },
  // The send button sits 12 in from the right edge; the styles above scroll to the edge.
  mainRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-end' as const,
    gap: SPACING.sm,
    paddingRight: SPACING.md,
  },
  // Send / mic / stop: centred on one line of the pill (the 44 god button, 6 padding and a 1 border each
  // side = 58), so they sit level with the icons; a longer message grows the pill up and they stay at its foot.
  actionSlot: {
    height: 58,
    justifyContent: 'center' as const,
  },
  // Pill container
  pill: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.xxl,
    paddingLeft: SPACING.lg,
    paddingRight: SPACING.xs,
    paddingVertical: SPACING.sm,
    minHeight: 56,
    borderWidth: 1,
    borderColor: 'transparent',
    ...shadows.small,
  },
  pillFocused: {
    borderColor: `${colors.primary}80`,
    ...shadows.glow,
  },
  // One box, edge to edge, in every mode: image or video mode adds the styles at its top, and nothing else moves.
  // Only the top corners are rounded; the input inside draws no edge of its own (the theme shadow is a boxShadow,
  // so it is cleared as one). Its bottom padding (with the home-indicator inset) is set where it is drawn.
  // Full width, edge to edge (Mac, 2026-11-07: the floating box read small and cramped). A straight top
  // edge with a hairline, like a system bar: rounded top corners left notches of the field showing
  // beside the screen's own curved corners. Image or video mode adds its style row inside.
  composer: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    marginHorizontal: 0,
    paddingHorizontal: SPACING.sm,
    overflow: 'hidden' as const,
    paddingTop: SPACING.xs,
    paddingBottom: SPACING.sm,
    ...shadows.small,
  },
  // Focus draws light to the field: the edge turns emerald with a soft emerald ring (desktop's composer).
  // Focus changes nothing: the keyboard coming up says it already (Mac, 2026-11-07: a line lit up
  // along the top while typing).
  composerFocused: {},
  pillInComposer: { backgroundColor: 'transparent', borderRadius: 0, boxShadow: [] },
  pillInput: {
    ...TYPOGRAPHY.h2,
    flex: 1,
    color: colors.text,
    // What you type is reading text: Geist, not the Mono kept for labels and numbers.
    minHeight: 36,
    maxHeight: 150,
    // One line sits on the row's centre, level with the god icon; more lines grow the field down.
    textAlignVertical: 'center' as const,
    // Android adds space above the font's ascent, which pushed the text above the icons' centre.
    includeFontPadding: false,
    paddingTop: Platform.OS === 'ios' ? SPACING.md : SPACING.sm,
    paddingBottom: Platform.OS === 'ios' ? SPACING.md : SPACING.sm,
    paddingRight: SPACING.xs,
  },
  assistantButton: {
    width: 36,
    height: 44,
    marginLeft: -SPACING.sm,
    marginRight: SPACING.xs,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  assistantGateContent: {
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xl,
    gap: SPACING.lg,
  },
  assistantGateText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
  // Push-to-talk hint that replaces the text field while holding to record: a recording dot on the
  // left, "‹ Slide to cancel" centred (the mic sits to the right, outside the pill).
  recordingRow: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    minHeight: 36,
  },
  recordingDot: {
    width: 8,
    height: 8,
    borderRadius: RADIUS.full,
    backgroundColor: colors.primary,
    marginRight: SPACING.sm,
  },
  slideToCancel: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.xxs,
  },
  slideToCancelText: {
    ...TYPOGRAPHY.body,
    color: colors.textMuted,
    fontFamily: FONTS.mono,
  },
  // Icons row inside pill (right side)
  pillIcons: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 0,
  },
  pillIconButton: {
    width: PILL_ICON_SIZE,
    height: PILL_ICON_SIZE,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: PILL_ICON_SIZE / 2,
    position: 'relative' as const,
  },
  pillIconButtonActive: {},
  pillIconButtonDisabled: {
    opacity: 0.4,
  },
  iconWrapper: {
    position: 'relative' as const,
  },
  toolWarningDot: {
    position: 'absolute' as const,
    top: -2,
    right: -2,
    width: 7,
    height: 7,
    borderRadius: RADIUS.sm,
    // One accent only (brand): the hint dot is emerald, not orange.
    backgroundColor: colors.primary,
  },
  // Small badge on image gen icon
  iconBadge: {
    position: 'absolute' as const,
    top: 2,
    right: 2,
    minWidth: 16,
    height: 14,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.xs,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  iconBadgeOn: {
    backgroundColor: colors.primary,
  },
  iconBadgeOff: {
    backgroundColor: colors.textMuted,
  },
  iconBadgeAuto: {
    backgroundColor: colors.textMuted,
  },
  iconBadgeText: {
    ...TYPOGRAPHY.labelSmall,
    fontWeight: '500' as const,
    color: colors.background,
  },
  // Circular action button (send/stop/mic)
  circleButton: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.full,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.primary,
  },
  // Stop is a quiet control (no shadow): red is kept for errors, and a full-contrast disc would outshine
  // the emerald that marks the one important thing on screen.
  circleButtonStop: {
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  // Stop control sized to match the audio-mode mic (AUDIO_MIC_SIZE), so the
  // center slot keeps one footprint across mic / loading / stop — no layout jump
  // when generation starts or playback runs.
  circleButtonLarge: {
    width: 56,
    height: 56,
    borderRadius: RADIUS.full,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.surfaceLight,
  },
  circleButtonIdle: {
    backgroundColor: colors.surface,
  },
  visionBadge: {
    backgroundColor: `${colors.primary}20`,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.md,
  },
  visionBadgeText: {
    ...TYPOGRAPHY.label,
    fontWeight: '500' as const,
    color: colors.primary,
  },
  // Audio mode layout
  audioModeRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.md,
    paddingVertical: SPACING.xxs, // tight — the mic already gives the row its height
  },
  // Voice cycle button — shows icon + voice name
  audioVoiceButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    height: 32,
    borderRadius: RADIUS.xl,
  },
  audioControlButton: {
    backgroundColor: colors.surface,
  },
  audioVoiceLabel: {
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
  },
});
