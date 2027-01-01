import React from 'react';
import { Linking, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { CONSUMER_INDEX } from '@offgrid/models';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { AnimatedPressable } from '../AnimatedPressable';

/** The Consumer AI Index, one tap away on top of the chat models. It opens in the phone's browser. */
export const ConsumerIndexCard: React.FC = () => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <AnimatedPressable
      style={styles.card}
      onPress={() => { Linking.openURL(CONSUMER_INDEX.url).catch(() => undefined); }}
      accessibilityRole="link"
      accessibilityLabel={CONSUMER_INDEX.title}
      testID="consumer-index"
    >
      <Icon name="bar-chart-2" size={18} color={colors.primary} />
      <View style={styles.text}>
        <Text style={styles.title}>{CONSUMER_INDEX.title}</Text>
        <Text style={styles.line}>{CONSUMER_INDEX.line}</Text>
      </View>
      <Icon name="external-link" size={16} color={colors.textMuted} />
    </AnimatedPressable>
  );
};

const createStyles = (colors: ThemeColors) => ({
  card: {
    ...cardSurface(colors),
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    minHeight: 56,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.lg,
  },
  text: { flex: 1 },
  title: { ...TYPOGRAPHY.bodySmall, color: colors.text },
  line: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
});
