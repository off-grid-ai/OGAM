import React from 'react';
import { View, Text } from 'react-native';
import { ScrollView } from '../ScrollView';
import { TouchableOpacity } from '../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { AppSheet } from '../AppSheet';
import { useTheme, useThemedStyles } from '../../theme';
import { useChatStore } from '../../stores/chatStore';
import type { Message } from '../../types';
import { createStyles } from './styles';
import { ConversationActionsSection } from './ConversationActionsSection';
import { ThinkingEffortSelector } from '../settings/ThinkingEffortSelector';
import { NextMessageSuggestionToggle } from '../settings/NextMessageSuggestionToggle';

interface GenerationSettingsModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenProject?: () => void;
  /** Opens Settings > Model settings. The screen navigates: a component does not import navigation. */
  onOpenModelSettings?: () => void;
  onOpenGallery?: () => void;
  onDeleteConversation?: () => void;
  onOpenTTSSettings?: () => void;
  conversationImageCount?: number;
  activeProjectName?: string | null;
  isRemote?: boolean;
}

/** The newest reply in the open chat that was measured. The numbers are the ones saved with the reply,
 *  so work the engine does afterwards (a suggested next message) never replaces them. */
const lastMeasuredReply = (messages: Message[] = []): Message | undefined =>
  [...messages]
    .reverse()
    .find(message => message.role === 'assistant' && Boolean(message.generationMeta?.tokenCount));

const LastReplyStats: React.FC = () => {
  const styles = useThemedStyles(createStyles);
  const reply = useChatStore(state =>
    lastMeasuredReply(
      state.conversations.find(chat => chat.id === state.activeConversationId)?.messages,
    ),
  );
  if (!reply) return null;
  const meta = reply.generationMeta;
  const speed = meta?.decodeTokensPerSecond || meta?.tokensPerSecond;
  const values = [
    speed ? `${speed.toFixed(1)} tokens a second` : null,
    `${meta?.tokenCount} tokens`,
    reply.generationTimeMs ? `${(reply.generationTimeMs / 1000).toFixed(1)}s` : null,
  ].filter((value): value is string => value !== null);
  return (
    <View style={styles.statsBar}>
      <Text style={styles.statsLabel}>Last reply</Text>
      {values.map((value, index) => (
        <React.Fragment key={value}>
          {index > 0 && <Text style={styles.statsSeparator}>•</Text>}
          <Text style={styles.statsValue}>{value}</Text>
        </React.Fragment>
      ))}
    </View>
  );
};

export const GenerationSettingsModal: React.FC<
  GenerationSettingsModalProps
> = ({
  visible,
  onClose,
  onOpenProject,
  onOpenModelSettings,
  onOpenGallery,
  onDeleteConversation,
  conversationImageCount = 0,
  activeProjectName,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <AppSheet
      sheet="generation-settings"
      visible={visible}
      onClose={onClose}
      // A fixed short height for its few rows. Dynamic sizing measured the scroll view as zero and
      // opened the sheet as a bare header (hand test 72).
      snapPoints={['52%']}
      title="Chat settings"
    >
      <LastReplyStats />

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.contentContainer}
        showsVerticalScrollIndicator={false}
      >
        <ConversationActionsSection
          onClose={onClose}
          onOpenProject={onOpenProject}
          onOpenGallery={onOpenGallery}
          conversationImageCount={conversationImageCount}
          activeProjectName={activeProjectName}
        />

        {/* Thinking effort is the active model's own (kept per model), so it sits with the chat. */}
        <View style={styles.settingGroup}>
          <ThinkingEffortSelector />
          <NextMessageSuggestionToggle />
        </View>

        {/* The model settings live in one place, Settings > Model settings, and this row opens it.
            The sheet used to copy every section (screen review). */}
        {onOpenModelSettings ? (
        <TouchableOpacity
          style={styles.actionRow}
          onPress={() => {
            onClose();
            setTimeout(onOpenModelSettings, 200);
          }}
          accessibilityRole="button"
          testID="chat-settings-open-model-settings"
        >
          <Icon name="sliders" size={16} color={colors.textSecondary} />
          <Text style={styles.actionText}>Model settings</Text>
          <Icon name="chevron-right" size={16} color={colors.textMuted} />
        </TouchableOpacity>
        ) : null}

        {/* Deleting the chat is not a setting: it sits last, apart from them (hand test 61). */}
        {onDeleteConversation ? (
          <TouchableOpacity
            style={styles.resetButton}
            onPress={() => {
              onClose();
              setTimeout(onDeleteConversation, 200);
            }}
            accessibilityRole="button"
            testID="chat-settings-delete-chat"
          >
            <Text style={styles.deleteChatText}>Delete chat</Text>
          </TouchableOpacity>
        ) : null}

        <View style={styles.bottomPadding} />
      </ScrollView>
    </AppSheet>
  );
};
