import React from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { formatFileSize, type ChatEngine, type EngineSticker } from '@offgrid/models';
import { TouchableOpacity } from './Touchable';
import { LoadingDots } from './LoadingDots';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { RADIUS, SPACING, TYPOGRAPHY } from '../constants';

/**
 * The ways to run one model, each said as what it gets you ("Fastest", "Smallest"), with the engine's name small
 * underneath. The best one for this phone is already chosen. A phone marks a way the model is already here in.
 * `looking` holds a place while Hugging Face is asked for more.
 */
export const EngineSwitch: React.FC<{
  stickers: readonly (EngineSticker & { bytes?: number })[];
  current: ChatEngine;
  here: readonly ChatEngine[];
  looking: boolean;
  onChange: (engine: ChatEngine) => void;
}> = ({ stickers, current, here, looking, onChange }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.container} testID="engine-switch">
      <Text style={styles.heading}>Best for this phone</Text>
      <View style={styles.list} accessibilityRole="radiogroup">
        {stickers.map(({ engine, title, maker, bytes }) => {
          const active = engine === current;
          return (
            <TouchableOpacity
              key={engine}
              style={[styles.option, active && styles.optionActive]}
              onPress={() => onChange(engine)}
              testID={`engine-option-${engine}`}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, checked: active }}
              accessibilityLabel={[title, maker, bytes ? formatFileSize(bytes) : '', here.includes(engine) ? 'on this phone' : ''].filter(Boolean).join(', ')}
            >
              <View style={styles.words}>
                <Text style={[styles.title, active && styles.titleActive]}>{title}</Text>
                <Text style={styles.maker}>{maker}</Text>
              </View>
              {here.includes(engine) && <Icon name="smartphone" size={16} color={active ? colors.primary : colors.textMuted} />}
              {!!bytes && <Text style={styles.size}>{formatFileSize(bytes)}</Text>}
            </TouchableOpacity>
          );
        })}
        {looking && <View style={styles.option} testID="engine-looking"><LoadingDots color={colors.textMuted} size={6} /></View>}
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  container: { paddingHorizontal: SPACING.xl, marginBottom: SPACING.lg },
  heading: { ...TYPOGRAPHY.h3, color: colors.text, marginBottom: SPACING.sm },
  list: { gap: SPACING.sm },
  option: {
    minHeight: 56,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  optionActive: { borderColor: colors.primary, backgroundColor: colors.surface },
  words: { flex: 1 },
  title: { ...TYPOGRAPHY.body, color: colors.text },
  titleActive: { color: colors.primary },
  maker: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  size: { ...TYPOGRAPHY.meta, color: colors.textSecondary },
});
