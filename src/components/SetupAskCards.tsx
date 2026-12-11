import React from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING } from '../constants';
import { Button } from './Button';
import { answerSetupAsk, useSetupAsks } from '../services/selfSetup/setupAsks';

/**
 * The assistant asks before it changes Off Grid AI: what changes, how to undo it, and two buttons.
 * Shown at the end of the open chat while the reply waits for the answer.
 */
export const SetupAskCards: React.FC = () => {
  const asks = useSetupAsks(state => state.asks);
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  if (!asks.length) return null;
  return (
    <>
      {asks.map(ask => (
        <View key={ask.id} style={styles.card} testID="setup-ask">
          <View style={styles.headerRow}>
            <Icon name="sliders" size={14} color={colors.primary} style={styles.leadIcon} />
            <Text style={styles.title}>{ask.title}</Text>
          </View>
          {ask.items.map(item => (
            <Text key={item} style={styles.item}>
              {item}
            </Text>
          ))}
          <Text style={styles.undo}>{ask.undo}</Text>
          <View style={styles.buttons}>
            <Button title="Not now" variant="ghost" size="small" onPress={() => answerSetupAsk(ask.id, false)} testID="setup-ask-no" />
            <Button title="Set it up" size="small" onPress={() => answerSetupAsk(ask.id, true)} testID="setup-ask-yes" />
          </View>
        </View>
      ))}
    </>
  );
};

const createStyles = (colors: ThemeColors) => ({
  card: {
    marginHorizontal: SPACING.md, marginBottom: SPACING.sm, padding: SPACING.md,
    borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
  },
  headerRow: { flexDirection: 'row' as const, alignItems: 'center' as const, marginBottom: SPACING.xs },
  leadIcon: { marginRight: SPACING.xs },
  title: { ...TYPOGRAPHY.h3, color: colors.text, flex: 1 },
  item: { ...TYPOGRAPHY.body, color: colors.text, marginBottom: SPACING.xs },
  undo: { ...TYPOGRAPHY.meta, color: colors.textSecondary, marginTop: SPACING.xs },
  buttons: { flexDirection: 'row' as const, justifyContent: 'flex-end' as const, gap: SPACING.sm, marginTop: SPACING.sm },
});
