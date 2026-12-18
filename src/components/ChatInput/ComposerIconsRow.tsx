import React from 'react';
import { View, Animated } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../../theme';
import { createStyles } from './styles';

type TriggerRef = React.RefObject<React.ElementRef<typeof TouchableOpacity> | null>;

interface ComposerIconsRowProps {
  /** Collapses the options icon once the user starts typing. Attach stays: a file is often the second
   *  thing a message needs, after its words. */
  hasText: boolean;
  iconsAnim: Animated.Value;
  optionsIconWidth: number;
  attachTriggerRef: TriggerRef;
  onAttachPress: () => void;
  quickSettingsTriggerRef: TriggerRef;
  onQuickSettingsPress: () => void;
  showSettingsDot: boolean;
  disabled?: boolean;
}

/**
 * The +/settings icon cluster on the right of the composer pill. Settings animates to zero width as
 * the user types. Extracted from ChatInput so that render stays under the max-lines lint budget.
 */
export const ComposerIconsRow: React.FC<ComposerIconsRowProps> = ({
  hasText, iconsAnim, optionsIconWidth, attachTriggerRef, onAttachPress,
  quickSettingsTriggerRef, onQuickSettingsPress, showSettingsDot, disabled,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.pillIcons}>
      <TouchableOpacity
        ref={attachTriggerRef}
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
      <Animated.View
        pointerEvents={hasText ? 'none' : 'auto'}
        style={[styles.pillIcons, {
          width: iconsAnim.interpolate({ inputRange: [0, 1], outputRange: [optionsIconWidth, 0] }),
          opacity: iconsAnim.interpolate({ inputRange: [0, 0.4], outputRange: [1, 0], extrapolate: 'clamp' }),
          overflow: 'hidden' as const,
        }]}
      >
        <TouchableOpacity
          ref={quickSettingsTriggerRef}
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
      </Animated.View>
    </View>
  );
};
