import React, { useState } from 'react';
import { View, TextInput, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { TouchableOpacity } from './Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { cardFill } from '../theme/surface';

export interface SearchFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  /** Spoken label of the clear button, e.g. "Clear chat search". */
  clearLabel?: string;
  onSubmitEditing?: () => void;
  autoFocus?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * The app's one search field (Chats, Projects, Models): the composer's look, a rounded field with a
 * hairline edge and a magnifier, the edge turning emerald while you type.
 */
// A 44 pt frame around the 16 pt clear glyph, pulled back so the field keeps its height.
const CLEAR_FRAME = { width: 44, height: 44, margin: -14, alignItems: 'center' as const, justifyContent: 'center' as const }; // balance-ok: 44pt touch frame pulled back

export const SearchField: React.FC<SearchFieldProps> = ({ value, onChangeText, placeholder, clearLabel = 'Clear search', onSubmitEditing, autoFocus, testID, style }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.row, focused && styles.rowFocused, style]}>
      {/* Decoration: the field's own label says it searches, so the glyph is hidden. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon name="search" size={16} color={colors.textMuted} />
      </View>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        // A placeholder is not a name: it goes once you type. The field keeps it as its label.
        accessibilityLabel={placeholder}
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        onSubmitEditing={onSubmitEditing}
        autoFocus={autoFocus}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        testID={testID}
      />
      {value ? (
        <TouchableOpacity onPress={() => onChangeText('')} accessibilityRole="button" accessibilityLabel={clearLabel} style={CLEAR_FRAME}>
          <Icon name="x" size={16} color={colors.textMuted} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    minHeight: 44,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    // Glass, as the rows below it: the field sits on the screen's field, not raised above it (Mac,
    // 2026-11-19: a raised white sheet with the controls inside it was "not looking very natural").
    backgroundColor: cardFill(colors),
  },
  // Focus draws light to the field: an emerald edge and a soft ring (the composer's focus).
  rowFocused: {
    borderColor: colors.heroBorder,
    boxShadow: `0px 0px 0px 4px ${colors.selectedFill}, 0px 0px 24px ${colors.selectedFill}`,
  },
  input: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    flex: 1,
    paddingVertical: SPACING.sm,
  },
});
