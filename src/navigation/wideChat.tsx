import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { ChatScreen, ChatsListScreen } from '../screens';
import { useChatStore } from '../stores';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { SPACING, TYPOGRAPHY } from '../constants';
import { useWideLayout } from '../hooks/useWideLayout';

/** The chats list beside the chat: wide enough for a title and its project tag. */
const CHATS_SIDEBAR_WIDTH = 340;

/**
 * Chats tab. On a phone, the list. On an iPad or a DeX window, the list beside an empty chat pane:
 * picking a chat opens it on the Chat route, which keeps the list beside it.
 */
export const ChatsTabScreen: React.FC = () => {
  const { wide } = useWideLayout();
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const hasChats = useChatStore(s => s.conversations.length > 0);
  // No chats yet: the list's own empty state (with New chat) says it once, across the window.
  if (!wide || !hasChats) return <ChatsListScreen />;
  return (
    <View style={styles.row}>
      <View style={styles.sidebar}>
        <ChatsListScreen />
      </View>
      <View style={styles.emptyPane}>
        <Icon name="message-circle" size={32} color={colors.textMuted} />
        <Text style={styles.emptyText}>Pick a chat, or start a new one.</Text>
      </View>
    </View>
  );
};

/**
 * Chat route. On a wide window the chats list stays beside the conversation, and the conversation keeps a
 * reading width. The chat sits in the same place in the tree on every width, so crossing 768pt or the first
 * send creating a chat never remounts it (a reply, queued messages and open pickers carry on).
 */
export const ChatRouteScreen: React.FC = () => {
  const { wide, width, columnInset } = useWideLayout();
  const styles = useThemedStyles(createStyles);
  const openConversationId = useChatStore(s => s.activeConversationId) ?? undefined;
  const hasChats = useChatStore(s => s.conversations.length > 0);
  // The first chat has nothing to sit beside: it takes the window until there is a list to pick from.
  const sidebar = wide && hasChats;
  return (
    <View style={styles.row}>
      {sidebar ? (
        <View style={styles.sidebar}>
          <ChatsListScreen openConversationId={openConversationId} />
        </View>
      ) : null}
      <View style={[styles.detail, { paddingHorizontal: columnInset(sidebar ? width - CHATS_SIDEBAR_WIDTH : width) }]}>
        <ChatScreen />
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  row: {
    flex: 1,
    flexDirection: 'row' as const,
    backgroundColor: colors.background,
  },
  sidebar: {
    width: CHATS_SIDEBAR_WIDTH,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  detail: {
    flex: 1,
  },
  emptyPane: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.md,
    padding: SPACING.xl,
  },
  emptyText: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
});
