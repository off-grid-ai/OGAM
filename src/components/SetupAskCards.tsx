import React from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { FONTS, TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { chatCardStyles } from './chatCardStyles';
import { Button } from './Button';
import { useChatStore } from '../stores/chatStore';
import { answerSetupAsk, useSetupAsks } from '../services/selfSetup/setupAsks';

/**
 * The assistant asks before it changes Off Grid AI: what changes, how to undo it, and two buttons.
 * Shown at the end of the chat whose reply asked, until it is answered.
 */
export const SetupAskCards: React.FC = () => {
  const openChat = useChatStore(state => state.activeConversationId);
  const asks = useSetupAsks(state => state.asks).filter(ask => !ask.conversationId || ask.conversationId === openChat);
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  if (!asks.length) return null;
  return (
    <>
      {asks.map(ask => (
        <View key={ask.id} style={styles.card} testID="setup-ask">
          <View style={styles.headerRow}>
            <Icon name={ask.icon ?? 'sliders'} size={14} color={colors.primary} style={styles.leadIcon} />
            <Text style={styles.title}>{ask.title}</Text>
          </View>
          {ask.items.map(item => (
            <Text key={item} style={styles.item}>
              {item}
            </Text>
          ))}
          {ask.diff ? (
            <View style={styles.diff} testID="setup-ask-diff">
              {ask.diff.split('\n').map((line, index) => (
                <Text
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  style={[styles.diffLine, line.startsWith('+') && styles.added, line.startsWith('-') && styles.removed]}
                >
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
          <Text style={styles.undo}>{ask.undo}</Text>
          <View style={styles.buttons}>
            <Button title="Not now" variant="ghost" size="small" onPress={() => answerSetupAsk(ask.id, false)} testID="setup-ask-no" />
            <Button title={ask.yes ?? 'Set it up'} size="small" onPress={() => answerSetupAsk(ask.id, true)} testID="setup-ask-yes" />
          </View>
        </View>
      ))}
    </>
  );
};

const createStyles = (colors: ThemeColors) => ({
  ...chatCardStyles(colors),
  item: { ...TYPOGRAPHY.body, color: colors.text, marginBottom: SPACING.xs },
  diff: { borderWidth: 1, borderColor: colors.border, borderRadius: RADIUS.md, padding: SPACING.sm },
  diffLine: { ...TYPOGRAPHY.meta, fontFamily: FONTS.mono, color: colors.textSecondary },
  added: { color: colors.primary },
  removed: { color: colors.error },
  undo: { ...TYPOGRAPHY.meta, color: colors.textSecondary, marginTop: SPACING.xs },
  buttons: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, justifyContent: 'flex-end' as const, gap: SPACING.sm, marginTop: SPACING.sm },
});
