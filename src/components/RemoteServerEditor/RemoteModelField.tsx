import React, { useMemo, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { ScrollView } from '../ScrollView';
import Icon from 'react-native-vector-icons/Feather';
import { AppSheet } from '../AppSheet';
import { AnimatedPressable } from '../AnimatedPressable';
import { SPACING, TYPOGRAPHY, RADIUS } from '../../constants';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import type { RemoteModelOption } from '../../types';
import { displayModelName } from '../../stores/remoteServerHelpers';
import { CapabilityBadges, type ModelCardCapabilities } from '../ModelCardContent';

interface Props {
  label: string;
  value: string;
  options: RemoteModelOption[];
  onChange: (modelId: string) => void;
  placeholder: string;
  testID: string;
  loading?: boolean;
  allowManualEntry?: boolean;
  /** What each option can do (vision, tools, thinking), shown under its name as on the model cards. */
  capabilitiesOf?: (option: RemoteModelOption) => ModelCardCapabilities | undefined;
}

/** A server-owned model choice. Manual ID entry remains the fallback for standard APIs without kinds. */
export const RemoteModelField: React.FC<Props> = ({
  label,
  value,
  options,
  onChange,
  placeholder,
  testID,
  loading = false,
  allowManualEntry = true,
  capabilitiesOf,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const selectedName = useMemo(
    () =>
      options.find(option => option.id === value)?.name ??
      (value ? displayModelName(value) : null),
    [options, value],
  );

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {loading ? (
        <View style={styles.select} testID={`${testID}-loading`}>
          <Text style={[styles.value, styles.placeholder]}>Loading models</Text>
        </View>
      ) : options.length > 0 ? (
        <>
          <AnimatedPressable
            testID={testID}
            style={styles.select}
            hapticType="selection"
            onPress={() => setOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${selectedName ?? 'Choose a model'}`}
          >
            <Text
              style={[styles.value, !selectedName && styles.placeholder]}
              numberOfLines={1}
            >
              {selectedName ?? 'Choose a model'}
            </Text>
            <Icon name="chevron-right" size={16} color={colors.textMuted} />
          </AnimatedPressable>
          <AppSheet
            sheet="remote-model-picker"
            visible={open}
            onClose={() => setOpen(false)}
            title={label.toUpperCase()}
            enableDynamicSizing
          >
            <ScrollView contentContainerStyle={styles.options}>
              {options.map(option => {
                const active = option.id === value;
                return (
                  <AnimatedPressable
                    key={option.id}
                    testID={`${testID}-option-${option.id}`}
                    style={[styles.option, active && styles.optionActive]}
                    hapticType="selection"
                    onPress={() => {
                      onChange(option.id);
                      setOpen(false);
                    }}
                  >
                    <View style={styles.optionText}>
                      <Text style={styles.optionName} numberOfLines={2}>
                        {option.name}
                      </Text>
                      <CapabilityBadges
                        capabilities={capabilitiesOf?.(option)}
                        isVisionModel={false}
                      />
                    </View>
                    {active ? (
                      <Icon name="check" size={16} color={colors.primary} />
                    ) : null}
                  </AnimatedPressable>
                );
              })}
            </ScrollView>
          </AppSheet>
        </>
      ) : allowManualEntry ? (
        <TextInput
          testID={testID}
          style={styles.input}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : (
        <View style={styles.select} testID={`${testID}-empty`}>
          <Text style={[styles.value, styles.placeholder]}>No installed models</Text>
        </View>
      )}
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  // Room above each field so its label does not touch the field before it (hand test 67).
  field: { gap: SPACING.sm as number, marginTop: SPACING.lg },
  label: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
  },
  select: {
    minHeight: 44,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  value: { ...TYPOGRAPHY.body, color: colors.text, flex: 1 },
  placeholder: { color: colors.textMuted },
  input: {
    ...TYPOGRAPHY.body,
    minHeight: 44,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
  },
  options: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.xl,
    gap: SPACING.sm as number,
  },
  option: {
    minHeight: 44,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    padding: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  optionActive: { borderColor: colors.primary },
  optionText: { flex: 1, gap: SPACING.xs },
  optionName: { ...TYPOGRAPHY.body, color: colors.text },
});
