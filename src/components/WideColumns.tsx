import React from 'react';
import { View, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { SPACING } from '../constants';
import { useWideLayout } from '../hooks/useWideLayout';

/**
 * Two columns side by side on a wide window (tablet, iPad, DeX), one column on a phone.
 * `left` and `right` keep the phone's reading order: left first, then right. `rightStyle` applies only
 * side by side (for example, to line the right column's top up with the left's first heading).
 */
export const WideColumns: React.FC<{
  left: React.ReactNode;
  right: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  rightStyle?: StyleProp<ViewStyle>;
  gap?: number;
}> = ({ left, right, style, rightStyle, gap = SPACING.xl }) => {
  const { wide } = useWideLayout();
  // A key each: reshaped in place when an open Fold or iPad is turned, the columns keep the phone's widths.
  if (!wide) {
    return (
      <View key="stack" style={style}>
        {left}
        {right}
      </View>
    );
  }
  return (
    <View key="wide" style={[styles.row, { gap }, style]}>
      <View style={styles.column}>{left}</View>
      <View style={[styles.column, rightStyle]}>{right}</View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0 },
});
