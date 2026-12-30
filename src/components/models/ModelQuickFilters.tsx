import React from 'react';
import { Text } from 'react-native';
import { ScrollView } from '../ScrollView';
import { TouchableOpacity } from '../Touchable';
import { useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { RADIUS, SPACING, TYPOGRAPHY } from '../../constants';

export type QuickFilter = 'all' | 'small' | 'smartest' | 'photos';

const CHOICES: readonly { key: QuickFilter; label: string }[] = [
  { key: 'all', label: 'For you' },
  { key: 'small', label: 'Smallest' },
  { key: 'smartest', label: 'Smartest' },
  { key: 'photos', label: 'Reads photos' },
];

/** What people look for in a model, one tap under search. Engines, sources and formats stay in Filters. */
export const ModelQuickFilters: React.FC<{ current?: QuickFilter; onPick: (choice: QuickFilter) => void }> = ({ current, onPick }) => {
  const styles = useThemedStyles(createStyles);
  return (
    <ScrollView
      horizontal showsHorizontalScrollIndicator={false} style={styles.bar} contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled" testID="model-quick-filters"
    >
      {CHOICES.map(({ key, label }) => (
        <TouchableOpacity
          key={key} style={[styles.chip, key === current && styles.chipOn]} onPress={() => onPick(key)}
          hitSlop={{ top: 4, bottom: 4 }} testID={`quick-filter-${key}`} accessibilityRole="button" accessibilityState={{ selected: key === current }}
        >
          <Text style={[styles.label, key === current && styles.labelOn]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
};

const createStyles = (colors: ThemeColors) => ({
  bar: { flexGrow: 0, flexShrink: 0, marginBottom: SPACING.md },
  row: { gap: SPACING.sm, paddingHorizontal: SPACING.xl },
  chip: {
    minHeight: 36, justifyContent: 'center' as const, paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.full, borderWidth: 1, borderColor: colors.border,
  },
  chipOn: { borderColor: colors.primary },
  label: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  labelOn: { color: colors.primary },
});
