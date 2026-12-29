import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { SPACING } from '../constants';

/**
 * Two or more buttons that share a line and fill it together. Where they
 * do not fit side by side, each takes its own full line. They never leave their card (a foldable's Home,
 * Mac 28 Dec 2026: "children that are going out of the container").
 */
export const ButtonRow: React.FC<{ children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }> = ({
  children,
  style,
  testID,
}) => (
  <View style={[row, style]} testID={testID}>
    {React.Children.toArray(children).map((child, index) => (
      <View key={(child as { key?: React.Key }).key ?? index} style={cell}>
        {child}
      </View>
    ))}
  </View>
);

const row: ViewStyle = { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm };
const cell: ViewStyle = { flexGrow: 1, maxWidth: '100%' };
