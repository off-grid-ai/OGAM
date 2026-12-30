import React from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { CHAT_ENGINE_NAMES, CHAT_ENGINE_NOTES, type ChatEngine } from '@offgrid/models';
import { TouchableOpacity } from './Touchable';
import { LoadingDots } from './LoadingDots';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { RADIUS, SPACING, TYPOGRAPHY } from '../constants';

/**
 * Which engine runs the model: the first choice on a model's page, since it decides which sizes there are. A phone
 * marks an engine the model is already here for. `looking` holds a place while Hugging Face is asked for more.
 */
export const EngineSwitch: React.FC<{
  engines: readonly ChatEngine[];
  current: ChatEngine;
  recommended?: ChatEngine;
  here: readonly ChatEngine[];
  looking: boolean;
  onChange: (engine: ChatEngine) => void;
}> = ({ engines, current, recommended, here, looking, onChange }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.container} testID="engine-switch">
      <Text style={styles.title}>Engine</Text>
      <View style={styles.row} accessibilityRole="tablist">
        {engines.map(engine => {
          const active = engine === current;
          return (
            <TouchableOpacity
              key={engine}
              style={[styles.option, active && styles.optionActive]}
              onPress={() => onChange(engine)}
              testID={`engine-option-${engine}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={[CHAT_ENGINE_NAMES[engine], here.includes(engine) ? 'on this phone' : ''].filter(Boolean).join(', ')}
            >
              <Text style={[styles.name, active && styles.nameActive]} numberOfLines={1}>{CHAT_ENGINE_NAMES[engine]}</Text>
              {here.includes(engine) && <Icon name="smartphone" size={14} color={active ? colors.primary : colors.textMuted} />}
            </TouchableOpacity>
          );
        })}
        {looking && <View style={styles.option} testID="engine-looking"><LoadingDots color={colors.textMuted} size={6} /></View>}
      </View>
      <Text style={styles.note}>
        {[current === recommended && engines.length > 1 ? 'Recommended for this phone.' : '', CHAT_ENGINE_NOTES[current]].filter(Boolean).join(' ')}
      </Text>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  container: { paddingHorizontal: SPACING.xl, marginBottom: SPACING.xl },
  title: { ...TYPOGRAPHY.h3, color: colors.text, marginBottom: SPACING.sm },
  row: { flexDirection: 'row' as const, gap: SPACING.sm },
  option: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.xs,
    paddingHorizontal: SPACING.xs,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  optionActive: { borderColor: colors.primary, backgroundColor: colors.surface },
  name: { ...TYPOGRAPHY.body, color: colors.textSecondary, flexShrink: 1 },
  nameActive: { color: colors.primary },
  note: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary, marginTop: SPACING.sm },
});
