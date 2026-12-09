import React from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { TouchableOpacity } from '../Touchable';
import { FONTS, SPACING, TYPOGRAPHY } from '../../constants';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';

/**
 * The suggested next message, inside the composer above the field (desktop offers the same words as
 * ghost text that Tab accepts). A tap puts them in the field to edit or send; the cross sets them
 * aside. Typing hides it, and it is gone once the chat moves on.
 */
export const NextMessageChip: React.FC<{
  text: string;
  onUse: () => void;
  onDismiss: () => void;
}> = ({ text, onUse, onDismiss }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row}>
      <TouchableOpacity
        style={styles.use}
        onPress={onUse}
        accessibilityRole="button"
        accessibilityLabel={`Suggested next message: ${text}`}
        accessibilityHint="Puts it in the message box"
        testID="next-message-suggestion"
      >
        <Icon name="corner-down-right" size={14} color={colors.textMuted} />
        <Text style={styles.text} numberOfLines={1}>
          {text}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={onDismiss}
        accessibilityRole="button"
        accessibilityLabel="Dismiss suggestion"
        hitSlop={8}
        testID="next-message-suggestion-dismiss"
        style={styles.dismiss}
      >
        <Icon name="x" size={14} color={colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.xs,
    paddingHorizontal: SPACING.sm,
  },
  use: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    paddingVertical: SPACING.xs,
  },
  text: {
    ...TYPOGRAPHY.bodySmall,
    fontFamily: FONTS.sans,
    color: colors.textSecondary,
    flexShrink: 1,
  },
  dismiss: { paddingLeft: SPACING.sm, paddingVertical: SPACING.xs },
});
