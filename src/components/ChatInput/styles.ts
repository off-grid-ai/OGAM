import { StyleSheet } from 'react-native';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { FONTS, TYPOGRAPHY, SPACING, RADIUS } from '../../constants';
import { Platform } from 'react-native';

// 44 pt: the frame is what a screen reader and a thumb measure, not hitSlop (hand test 37).
const PILL_ICON_SIZE = 44;

export const createStyles = (colors: ThemeColors, shadows: ThemeShadows) => ({
  // The bar holds one box in line with the messages; anything queued above it keeps the same side inset.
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
    backgroundColor: colors.surfaceLight,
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
  // Text on its own full-width row, the controls under it (Mac, 2026-12-28: one row left the words no room).
  textRow: {
    flexDirection: 'row' as const,
    paddingHorizontal: SPACING.sm,
  },
  /** The empty field while live words show in its place: mounted, out of the layout, unseen. */
  textRowBehind: {
    position: 'absolute' as const,
    left: SPACING.sm,
    right: SPACING.sm,
    opacity: 0,
  },
  /** The text row's size and inset; past three lines the oldest words slide out at the top. */
  liveWordsRow: {
    minHeight: 44,
    maxHeight: 88,
    justifyContent: 'flex-end' as const,
    overflow: 'hidden' as const,
    // Android's text field insets its text by 4 more, and centres it.
    paddingHorizontal: Platform.OS === 'android' ? SPACING.md : SPACING.sm,
    paddingTop: Platform.OS === 'android' ? SPACING.xs : SPACING.sm,
    paddingBottom: Platform.OS === 'android' ? SPACING.md : SPACING.sm,
  },
  liveWords: {
    ...TYPOGRAPHY.h2,
    color: colors.text,
    includeFontPadding: false,
  },
  /** Words still a guess: lighter, until their slice settles. */
  liveWordsGuess: {
    color: colors.textMuted,
  },
  controlsRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    minHeight: PILL_ICON_SIZE,
  },
  // One rounded surface at the message list's side margin, in every mode. Focus changes nothing: the
  // keyboard coming up says it already (Mac, 2026-11-07: a line lit up along the top while typing).
  composer: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.xxl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    marginHorizontal: SPACING.xl,
    padding: SPACING.sm,
    overflow: 'hidden' as const,
    ...shadows.small,
  },
  pillInput: {
    ...TYPOGRAPHY.h2,
    flex: 1,
    color: colors.text,
    // What you type is reading text: Geist, not the Mono kept for labels and numbers.
    minHeight: 44,
    maxHeight: 150,
    textAlignVertical: 'center' as const,
    // Android adds space above the font's ascent, which pushed the text above the icons' centre.
    includeFontPadding: false,
    paddingTop: Platform.OS === 'ios' ? SPACING.md : SPACING.sm,
    paddingBottom: Platform.OS === 'ios' ? SPACING.md : SPACING.sm,
  },
  assistantButton: {
    width: PILL_ICON_SIZE,
    height: PILL_ICON_SIZE,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  assistantGateContent: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xl,
    gap: SPACING.lg,
  },
  assistantGateText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
  // Push-to-talk hint that replaces the icons while holding to record: a recording dot on the
  // left, "‹ Slide to cancel" centred (the mic sits to its right).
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
    flexShrink: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.xs,
    height: 32,
    borderRadius: RADIUS.xl,
  },
  audioControlButton: {
    backgroundColor: colors.surface,
  },
  audioVoiceLabel: {
    flexShrink: 1,
    ...TYPOGRAPHY.meta,
    color: colors.textSecondary,
  },
});
