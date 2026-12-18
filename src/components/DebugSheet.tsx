import React from 'react';
import { View, Text } from 'react-native';
import { ScrollView } from './ScrollView';
import { AppSheet } from './AppSheet';
import { useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { TYPOGRAPHY, SPACING, APP_CONFIG, RADIUS, TRACKING } from '../constants';
import { DebugInfo, Project, Conversation, Message } from '../types';
import { resolveSystemPrompt } from '../utils/systemPrompt';

interface DebugSheetProps {
  visible: boolean;
  onClose: () => void;
  debugInfo: DebugInfo | null;
  activeProject: Project | null;
  settings: { systemPrompt?: string };
  activeConversation: Conversation | null;
}

export const DebugSheet: React.FC<DebugSheetProps> = ({
  visible,
  onClose,
  debugInfo,
  activeProject,
  settings,
  activeConversation,
}) => {
  const styles = useThemedStyles(createStyles);

  return (
    <AppSheet
      sheet="debug-log"
      visible={visible}
      onClose={onClose}
      snapPoints={['35%', '65%', '90%']}
      title="Debug Info"
    >
      <ScrollView style={styles.debugContent}>
        {/* Context Stats */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>Context Stats</Text>
          <View style={styles.debugStats}>
            <View style={styles.debugStat}>
              <Text style={styles.debugStatValue}>
                {debugInfo?.estimatedTokens || 0}
              </Text>
              <Text style={styles.debugStatLabel}>Tokens Used</Text>
            </View>
            <View style={styles.debugStat}>
              <Text style={styles.debugStatValue}>
                {debugInfo?.maxContextLength || APP_CONFIG.maxContextLength}
              </Text>
              <Text style={styles.debugStatLabel}>Max Context</Text>
            </View>
            <View style={styles.debugStat}>
              <Text style={styles.debugStatValue}>
                {(debugInfo?.contextUsagePercent || 0).toFixed(1)}%
              </Text>
              <Text style={styles.debugStatLabel}>Usage</Text>
            </View>
          </View>
          <View style={styles.contextBar}>
            <View
              style={[
                styles.contextBarFill,
                { width: `${Math.min(debugInfo?.contextUsagePercent || 0, 100)}%` }
              ]}
            />
          </View>
        </View>

        {/* Message Stats */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>Message Stats</Text>
          <View style={styles.debugRow}>
            <Text style={styles.debugLabel}>Original Messages:</Text>
            <Text style={styles.debugValue}>{debugInfo?.originalMessageCount || 0}</Text>
          </View>
          <View style={styles.debugRow}>
            <Text style={styles.debugLabel}>After Context Mgmt:</Text>
            <Text style={styles.debugValue}>{debugInfo?.managedMessageCount || 0}</Text>
          </View>
          <View style={styles.debugRow}>
            <Text style={styles.debugLabel}>Truncated:</Text>
            <Text style={[styles.debugValue, debugInfo?.truncatedCount ? styles.debugWarning : null]}>
              {debugInfo?.truncatedCount || 0}
            </Text>
          </View>
        </View>

        {/* Active Project */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>Active Project</Text>
          <View style={styles.debugRow}>
            <Text style={styles.debugLabel}>Name:</Text>
            <Text style={styles.debugValue}>{activeProject?.name || 'Default'}</Text>
          </View>
        </View>

        {/* System Prompt */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>System Prompt</Text>
          <View style={styles.debugCodeBlock}>
            <Text style={styles.debugCode} selectable>
              {resolveSystemPrompt(debugInfo?.systemPrompt, settings.systemPrompt)}
            </Text>
          </View>
        </View>

        {/* Formatted Prompt (Last Sent) */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>Last Formatted Prompt</Text>
          <Text style={styles.debugHint}>
            This is the exact prompt sent to the LLM (ChatML format)
          </Text>
          <View style={styles.debugCodeBlock}>
            <Text style={styles.debugCode} selectable>
              {debugInfo?.formattedPrompt || 'Send a message to see the formatted prompt'}
            </Text>
          </View>
        </View>

        {/* Current Conversation Messages */}
        <View style={styles.debugSection}>
          <Text style={styles.debugSectionTitle}>
            Conversation Messages ({activeConversation?.messages.length || 0})
          </Text>
          <ConversationMessages messages={activeConversation?.messages ?? []} styles={styles} />
        </View>
      </ScrollView>
    </AppSheet>
  );
};

/**
 * One row per message of the open chat. A component, not an inline map: the chat screen re-renders
 * DebugSheet on every change (opening the project sheet, each streamed token) while the sheet is
 * closed, and an inline map built a row for every message each time. AppSheet mounts its children only
 * while open, so these rows are built only when someone is reading them.
 */
const ConversationMessages: React.FC<{
  messages: Message[];
  styles: ReturnType<typeof createStyles>;
}> = ({ messages, styles }) => (
  <>
    {messages.map((msg, index) => (
      <View key={msg.id} style={styles.debugMessage}>
        <View style={styles.debugMessageHeader}>
          <Text style={[
            styles.debugMessageRole,
            msg.role === 'user' ? styles.debugRoleUser : styles.debugRoleAssistant
          ]}>
            {msg.role.toUpperCase()}
          </Text>
          <Text style={styles.debugMessageIndex}>#{index + 1}</Text>
        </View>
        <Text style={styles.debugMessageContent} numberOfLines={3}>
          {msg.content}
        </Text>
      </View>
    ))}
  </>
);

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  debugContent: {
    padding: SPACING.lg,
  },
  debugSection: {
    marginBottom: SPACING.xl,
  },
  debugSectionTitle: {
    ...TYPOGRAPHY.body,
    fontWeight: '500' as const,
    color: colors.primary,
    marginBottom: SPACING.sm,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wide,
  },
  debugStats: {
    flexDirection: 'row' as const,
    justifyContent: 'space-around' as const,
    marginBottom: SPACING.md,
  },
  debugStat: {
    alignItems: 'center' as const,
  },
  debugStatValue: {
    ...TYPOGRAPHY.h1,
    fontWeight: '500' as const,
    color: colors.text,
  },
  debugStatLabel: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  contextBar: {
    height: 8,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.sm,
    overflow: 'hidden' as const,
  },
  contextBarFill: {
    height: '100%' as const,
    backgroundColor: colors.primary,
    borderRadius: RADIUS.sm,
  },
  debugRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.surface,
  },
  debugLabel: {
    ...TYPOGRAPHY.h3,
    color: colors.textSecondary,
  },
  debugValue: {
    ...TYPOGRAPHY.h3,
    color: colors.text,
    fontWeight: '500' as const,
  },
  debugWarning: {
    color: colors.warning,
  },
  debugCodeBlock: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  debugCode: {
    ...TYPOGRAPHY.meta,
    color: colors.text,
  },
  debugHint: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    fontStyle: 'italic' as const,
    marginBottom: SPACING.sm,
  },
  debugMessage: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
  },
  debugMessageHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.sm,
  },
  debugMessageRole: {
    ...TYPOGRAPHY.meta,
    fontWeight: '500' as const,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xxs,
    borderRadius: RADIUS.sm,
  },
  debugRoleUser: {
    backgroundColor: `${colors.primary  }30`,
    color: colors.primary,
  },
  debugRoleAssistant: {
    backgroundColor: `${colors.info  }30`,
    color: colors.info,
  },
  debugMessageIndex: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
  },
  debugMessageContent: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
  },
});
