import React from 'react';
import { View, Text } from 'react-native';
import { TouchableOpacity } from './Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { textSizedStyles } from '../theme/textSize';

interface NumericStepperProps {
  value: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  testID?: string;
  /** What a screen reader calls each part. */
  labels?: { decrease: string; increase: string; reset?: string };
  /** Tapping the number goes back to its default. */
  onReset?: () => void;
  /** Sits at the end of a settings row, not on a line of its own. */
  inRow?: boolean;
}

export const NumericStepper: React.FC<NumericStepperProps> = ({
  value,
  min,
  max,
  step,
  decimals = 0,
  onChange,
  formatValue,
  testID,
  labels,
  onReset,
  inRow = false,
}) => {
  const styles = useStyles();
  const { colors } = useTheme();

  const round = (v: number) => Math.round(v / step) * step;

  const decrement = () => {
    const next = round(value - step);
    if (next >= min) onChange(parseFloat(next.toFixed(decimals)));
  };

  const increment = () => {
    const next = round(value + step);
    if (next <= max) onChange(parseFloat(next.toFixed(decimals)));
  };

  const display = formatValue ? formatValue(value) : value.toFixed(decimals);
  const canDecrement = value > min;
  const canIncrement = value < max;

  const number = (
    <Text testID={testID ? `${testID}-value` : undefined} style={[styles.value, inRow && styles.valueInRow, { color: colors.primary, borderColor: colors.border, backgroundColor: colors.surfaceLight }]}>
      {display}
    </Text>
  );

  return (
    <View style={[styles.row, inRow && styles.inRow]}>
      <TouchableOpacity
        testID={testID ? `${testID}-decrement` : undefined}
        onPress={decrement}
        accessibilityRole="button"
        accessibilityLabel={labels?.decrease}
        disabled={!canDecrement}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={[styles.button, { borderColor: colors.border, backgroundColor: colors.surface }, !canDecrement && styles.buttonDisabled]}
      >
        <Icon name="minus" size={14} color={canDecrement ? colors.text : colors.textMuted} />
      </TouchableOpacity>

      {onReset ? (
        <TouchableOpacity onPress={onReset} testID={testID ? `${testID}-reset` : undefined} accessibilityRole="button" accessibilityLabel={labels?.reset} accessibilityValue={{ text: display }}>
          {number}
        </TouchableOpacity>
      ) : number}

      <TouchableOpacity
        testID={testID ? `${testID}-increment` : undefined}
        onPress={increment}
        accessibilityRole="button"
        accessibilityLabel={labels?.increase}
        disabled={!canIncrement}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={[styles.button, { borderColor: colors.border, backgroundColor: colors.surface }, !canIncrement && styles.buttonDisabled]}
      >
        <Icon name="plus" size={14} color={canIncrement ? colors.text : colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
};

const useStyles = textSizedStyles({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  inRow: { marginTop: 0, marginLeft: SPACING.sm },
  valueInRow: { minWidth: 56 },
  button: {
    width: 32,
    height: 32,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonDisabled: {
    opacity: 0.35,
  },
  value: {
    ...TYPOGRAPHY.body,
    fontWeight: '400',
    minWidth: 72,
    textAlign: 'center',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    overflow: 'hidden',
  },
});
