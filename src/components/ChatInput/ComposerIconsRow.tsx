import React from 'react';
import { View } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../../theme';
import { createStyles } from './styles';

interface ComposerIconsRowProps {
  onAttachPress: () => void;
  onQuickSettingsPress: () => void;
  showSettingsDot: boolean;
  disabled?: boolean;
  /** The Assistant switch, after the gear. */
  children?: React.ReactNode;
}

/** The controls at the left of the composer's bottom row: attach, chat options, then the Assistant switch. */
export const ComposerIconsRow: React.FC<ComposerIconsRowProps> = ({
  onAttachPress, onQuickSettingsPress, showSettingsDot, disabled, children,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.pillIcons}>
      <TouchableOpacity
        testID="attach-button"
        accessibilityRole="button"
        accessibilityLabel="Attach"
        style={styles.pillIconButton}
        onPress={onAttachPress}
        disabled={disabled}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <Icon name="plus" size={20} color={disabled ? colors.textMuted : colors.textSecondary} />
      </TouchableOpacity>
      <TouchableOpacity
        testID="quick-settings-button"
        accessibilityRole="button"
        accessibilityLabel="Chat options"
        style={styles.pillIconButton}
        onPress={onQuickSettingsPress}
        disabled={disabled}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <View style={styles.iconWrapper}>
          <Icon name="settings" size={18} color={disabled ? colors.textMuted : colors.textSecondary} />
          {showSettingsDot && <View style={styles.toolWarningDot} />}
        </View>
      </TouchableOpacity>
      {children}
    </View>
  );
};
