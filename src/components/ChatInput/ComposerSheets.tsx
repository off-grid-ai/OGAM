import React, { useCallback, useRef, useState } from 'react';
import { REASONING_BUDGET_AUTO, thinkingEffortOf, thinkingEffortsFor } from '@offgrid/models';
import { useThinkingSupport } from '../../hooks/useThinkingSupport';
import { thinkingBudgetSteps } from '../settings/textGenAdvancedSections';
import { FEATURE_NAMES } from '@offgrid/features';
import { View, Text, StyleSheet } from 'react-native';
import { AppSheet } from '../AppSheet';
import { ChoiceSheet } from '../ChoiceSheet';
import { TouchableOpacity } from '../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme } from '../../theme';
import { ImageModeState } from '../../types';
import { useFeatureOn } from '../../hooks/useFeatureSwitch';
import { useAppStore } from '../../stores';
import { triggerHaptic } from '../../utils/haptics';
import { TYPOGRAPHY, SPACING } from '../../constants';
import { getSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { QuickBadge, type QuickBadgeTone } from './QuickBadge';
import { textSizedStyles } from '../../theme/textSize';

const TOOL_WARNING_COLOR = '#F59E0B';

// ─── Shared Styles ──────────────────────────────────────────────────────────

export const useSheetRowStyles = textSizedStyles({
  rows: { paddingBottom: SPACING.xl },
  // Every row the same 44 pt, so the menu reads as one column of controls.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    // Level with the sheet's title.
    paddingHorizontal: SPACING.xl,
    gap: SPACING.md,
  },
  // Modes above, the tool screens below.
  divider: { height: StyleSheet.hairlineWidth, marginVertical: SPACING.xs },
  // A menu item is words: Geist, sentence case (hand test 60: Title Case in Mono).
  rowLabel: {
    flex: 1,
    ...TYPOGRAPHY.body,
  },
});

/** Whether one of the composer's sheets is open. */
export function useSheetOpen() {
  const [visible, setVisible] = useState(false);
  const show = useCallback(() => setVisible(true), []);
  const hide = useCallback(() => setVisible(false), []);
  return { visible, show, hide };
}

// ─── Chat Options ───────────────────────────────────────────────────────────

interface QuickSettingsSheetProps {
  visible: boolean;
  onClose: () => void;
  imageMode: ImageModeState;
  onImageModeToggle: () => void;
  onVideoModeToggle?: () => void;
  imageModelLoaded: boolean;
  supportsThinking: boolean;
  supportsToolCalling: boolean;
  enabledToolCount: number;
  onToolsPress?: () => void;
  /** Tools tapped on a model that cannot use them: the composer says so, with Choose model. */
  onToolsUnsupported?: () => void;
  mcpToolCount?: number;
  onMcpPress?: () => void;
}

function getImageModeBadge(mode: ImageModeState): { label: string; tone: QuickBadgeTone } {
  if (mode === 'force') return { label: 'ON', tone: 'on' };
  if (mode === 'disabled' || mode === 'video')
    return { label: 'OFF', tone: 'off' };
  return { label: 'Auto', tone: 'off' };
}

function getToolsStyle(supported: boolean, count: number, colors: any) {
  let iconColor = colors.textMuted;
  let labelColor = colors.textMuted;
  let badgeLabel = 'N/A';

  if (supported) {
    // The icon and badge stay neutral - this row is a utility count, not an
    // on/off state, so it should not read as "active/highlighted" in green.
    iconColor = colors.text;
    labelColor = colors.text;
    badgeLabel = String(count);
  }

  return { iconColor, labelColor, badgeLabel };
}

export const QuickSettingsSheet: React.FC<QuickSettingsSheetProps> = ({
  visible,
  onClose,
  imageMode,
  onImageModeToggle,
  onVideoModeToggle,
  imageModelLoaded,
  supportsThinking,
  supportsToolCalling,
  enabledToolCount,
  onToolsPress,
  onToolsUnsupported,
  mcpToolCount = 0,
  onMcpPress,
}) => {
  const sheetRowStyles = useSheetRowStyles();
  const { colors } = useTheme();
  const imagesOn = useFeatureOn('images');
  const videoOn = useFeatureOn('video');
  const thinkingEnabled = useAppStore(state => state.settings.thinkingEnabled);
  const reasoningBudget = useAppStore(state => state.settings.reasoningBudget);
  const maxTokens = useAppStore(state => state.settings.maxTokens);
  const updateSettings = useAppStore(state => state.updateSettings);
  // The switch is the active model's own; the badge names its effort level when one fits.
  const { support: thinkingSupport } = useThinkingSupport();
  const thinkingLevels = thinkingEffortsFor(thinkingSupport, thinkingBudgetSteps(maxTokens));
  const thinkingEffort = thinkingEffortOf(
    thinkingLevels,
    thinkingEnabled,
    reasoningBudget ?? REASONING_BUDGET_AUTO,
  );
  const thinkingLevel = thinkingLevels.find(level => level.effort === thinkingEffort);
  const thinkingBadge = thinkingEnabled ? (thinkingLevel?.label ?? 'ON').toUpperCase() : 'OFF';
  const toolCountHintDismissed = useAppStore(state => state.toolCountHintDismissed);

  // A row that opens another screen or sheet runs once this one has gone (iOS can't open one over a closing one).
  const next = useRef<(() => void) | null>(null);
  const runNext = () => {
    const run = next.current;
    next.current = null;
    run?.();
  };
  const closeThen = (run?: () => void) => {
    next.current = run ?? null;
    onClose();
  };

  const imgBadge = getImageModeBadge(imageMode);
  const tools = getToolsStyle(supportsToolCalling, enabledToolCount, colors);
  // The "Voice" row is provided by the pro audio feature via a slot. Free
  // builds render nothing here.
  const AudioRow = getSlot(SLOTS.quickSettingsAudioRow);

  // Tools and MCP warnings are independent — each turns amber at 3+
  const showToolsWarning = supportsToolCalling && enabledToolCount >= 3 && !toolCountHintDismissed;

  const toolIconColor = showToolsWarning ? TOOL_WARNING_COLOR : colors.textSecondary;

  return (
    <AppSheet sheet="chat-options" visible={visible} onClose={onClose} onClosed={runNext} title="Chat options" closeLabel="" enableDynamicSizing>
      <View style={sheetRowStyles.rows}>
        {imagesOn ? (
        <TouchableOpacity
          testID="quick-image-mode"
          style={sheetRowStyles.row}
          onPress={() => {
            triggerHaptic('impactLight');
            onImageModeToggle();
          }}
        >
          <Icon
            name="image"
            size={16}
            color={imageModelLoaded || imageMode === 'force' ? colors.textSecondary : colors.textMuted}
          />
          <Text style={[sheetRowStyles.rowLabel, { color: colors.text }]}>
            Image
          </Text>
          <QuickBadge
            testID={imageMode === 'force' ? 'image-mode-force-badge' : undefined}
            tone={imgBadge.tone}
            label={imgBadge.label}
          />
        </TouchableOpacity>
        ) : null}

        {videoOn ? (
        <TouchableOpacity
          testID="quick-video-mode"
          disabled={!onVideoModeToggle}
          accessibilityRole="button"
          accessibilityState={{
            selected: imageMode === 'video',
            disabled: !onVideoModeToggle,
          }}
          style={sheetRowStyles.row}
          onPress={() => {
            triggerHaptic('impactLight');
            onVideoModeToggle?.();
          }}
        >
          <Icon
            name="video"
            size={16}
            color={colors.textSecondary}
          />
          <Text style={[sheetRowStyles.rowLabel, { color: colors.text }]}>
            Video
          </Text>
          <QuickBadge tone={imageMode === 'video' ? 'on' : 'off'} label={imageMode === 'video' ? 'ON' : 'OFF'} />
        </TouchableOpacity>
        ) : null}

        {supportsThinking && (
          <TouchableOpacity
            testID="quick-thinking-toggle"
            style={sheetRowStyles.row}
            onPress={() => {
              triggerHaptic('impactLight');
              updateSettings({ thinkingEnabled: !thinkingEnabled });
            }}
          >
            <Icon
              name="zap"
              size={16}
              color={colors.textSecondary}
            />
            <Text
              style={[sheetRowStyles.rowLabel, { color: colors.text }]}
            >
              Thinking
            </Text>
            <QuickBadge tone={thinkingEnabled ? 'on' : 'off'} label={thinkingBadge} />
          </TouchableOpacity>
        )}

        {AudioRow && <AudioRow styles={sheetRowStyles} onClose={onClose} />}

        <View style={[sheetRowStyles.divider, { backgroundColor: colors.borderLight }]} />

        <TouchableOpacity
          testID="quick-tools"
          style={sheetRowStyles.row}
          onPress={() => {
            triggerHaptic('impactLight');
            closeThen(supportsToolCalling ? onToolsPress : onToolsUnsupported);
          }}
        >
          <Icon name="tool" size={16} color={toolIconColor} />
          <Text
            style={[sheetRowStyles.rowLabel, { color: tools.labelColor }]}
          >
            Tools
          </Text>
          <QuickBadge tone={showToolsWarning ? 'warn' : 'count'} label={tools.badgeLabel} />
          <Icon name="chevron-right" size={14} color={colors.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          testID="quick-pro-tools"
          style={sheetRowStyles.row}
          onPress={() => {
            triggerHaptic('impactLight');
            closeThen(onMcpPress);
          }}
        >
          <Icon name="package" size={16} color={colors.textSecondary} />
          <Text style={[sheetRowStyles.rowLabel, { color: colors.text }]}>
            {FEATURE_NAMES.connectors}
          </Text>
          {mcpToolCount > 0 && (
            <QuickBadge tone="count" label={mcpToolCount} />
          )}
          <Icon name="chevron-right" size={14} color={colors.textMuted} />
        </TouchableOpacity>
      </View>
    </AppSheet>
  );
};

// ─── Attach ─────────────────────────────────────────────────────────────────

/** One thing the + can add. Text and voice mode show the same list. */
export interface AttachChoice {
  key: 'camera' | 'library' | 'photo' | 'document' | 'folder';
  label: string;
  icon: string;
  onPress: () => void;
}

interface AttachSheetProps {
  visible: boolean;
  onClose: () => void;
  choices: AttachChoice[];
}

export const AttachSheet: React.FC<AttachSheetProps> = ({ visible, onClose, choices }) => (
  <ChoiceSheet
    sheet="attach"
    title="Attach"
    visible={visible}
    onClose={onClose}
    rows={choices.map(choice => ({ ...choice, testID: `attach-${choice.key}` }))}
  />
);
