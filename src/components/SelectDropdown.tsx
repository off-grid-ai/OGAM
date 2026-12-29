import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { AppSheet } from './AppSheet';
import { ListGroup, listRowStyle } from './ListGroup';
import { ScrollView } from './ScrollView';
import { TouchableOpacity } from './Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { SPACING, TYPOGRAPHY, RADIUS } from '../constants';
import type { ThemeColors } from '../theme';
import { useThemedStyles } from '../theme';

interface SelectDropdownOption {
  value: string;
  label: string;
}

interface SelectDropdownProps {
  value: string;
  options: readonly SelectDropdownOption[];
  onChange: (value: string) => void;
  accessibilityLabel: string;
  testID?: string;
}

/** One compact selector for settings whose option count can grow with user data. The options open in the app's bottom sheet. */
export const SelectDropdown: React.FC<SelectDropdownProps> = ({
  value,
  options,
  onChange,
  accessibilityLabel,
  testID,
}) => {
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.value === value) ?? options[0];

  return (
    <View style={styles.selectDropdown}>
      <TouchableOpacity
        style={styles.selectDropdownTrigger}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ expanded: open }}
        activeOpacity={0.8}
        onPress={() => setOpen(true)}
        testID={testID}
      >
        <Text style={styles.selectDropdownText} numberOfLines={1}>
          {selected?.label ?? ''}
        </Text>
        <Icon
          name="chevron-down"
          size={16}
          color={styles.selectDropdownIcon.color}
        />
      </TouchableOpacity>
      <AppSheet
        sheet="select-option"
        visible={open}
        onClose={() => setOpen(false)}
        title={accessibilityLabel}
        closeLabel=""
        enableDynamicSizing
      >
        <ScrollView contentContainerStyle={styles.selectDropdownList}>
          <ListGroup>
            {options.map(option => {
              const active = option.value === value;
              return (
                <TouchableOpacity
                  key={option.value}
                  style={styles.selectDropdownOption}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  activeOpacity={0.8}
                  onPress={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  testID={testID ? `${testID}-option-${option.value}` : undefined}
                >
                  <Text style={styles.selectDropdownText} numberOfLines={1}>
                    {option.label}
                  </Text>
                  {active ? <Icon name="check" size={16} color={styles.selectDropdownIconActive.color} /> : null}
                </TouchableOpacity>
              );
            })}
          </ListGroup>
        </ScrollView>
      </AppSheet>
    </View>
  );
};

function createStyles(colors: ThemeColors) {
  return {
    selectDropdown: {
      width: '100%' as const,
    },
    selectDropdownTrigger: {
      minHeight: 44,
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      justifyContent: 'space-between' as const,
      gap: SPACING.sm,
      paddingHorizontal: SPACING.md,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: RADIUS.md,
      backgroundColor: colors.surfaceLight,
    },
    selectDropdownText: {
      ...TYPOGRAPHY.body,
      color: colors.text,
      flex: 1,
    },
    selectDropdownIcon: { color: colors.textMuted },
    selectDropdownIconActive: { color: colors.primary },
    selectDropdownList: {
      paddingHorizontal: SPACING.xl,
      paddingTop: SPACING.md,
      paddingBottom: SPACING.xl,
    },
    selectDropdownOption: { ...listRowStyle, minHeight: 52, gap: SPACING.md },
  };
}
