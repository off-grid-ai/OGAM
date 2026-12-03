/**
 * A list of models. On a phone it is a ListGroup: one surface divided by hairlines. On a wide window
 * (tablet, iPad, DeX) each model is its own tile in a grid across the width, the same as the Text tab,
 * so no row stretches across the window with its name at one end and its button at the other.
 */
import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { cardSurface } from '../theme/surface';
import { SPACING } from '../constants';
import { useWideLayout } from '../hooks/useWideLayout';
import { ListGroup } from './ListGroup';

/** A tile is at least this wide, so a DeX window or an iPad in landscape gets three or more. */
const TILE_MIN = 380;

export const ModelGrid: React.FC<{
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** On a phone, leave the rows as they are (cards that bring their own surface) instead of grouping them. */
  ungroupedOnPhone?: boolean;
}> = ({ children, style, testID, ungroupedOnPhone = false }) => {
  const { wide, width } = useWideLayout();
  const styles = useThemedStyles(createStyles);
  if (!wide && ungroupedOnPhone) {
    return (
      <View style={style} testID={testID}>
        {children}
      </View>
    );
  }
  if (!wide) {
    return (
      <ListGroup style={style} testID={testID}>
        {children}
      </ListGroup>
    );
  }
  const columns = Math.max(2, Math.floor(width / TILE_MIN));
  const cellWidth = `${100 / columns}%` as const;
  const rows = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[styles.grid, style]} testID={testID}>
      {rows.map((row, index) => (
        <View key={(row as { key?: React.Key }).key ?? index} style={[styles.cell, { width: cellWidth }]}>
          <View style={styles.tile}>{row}</View>
        </View>
      ))}
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  // The cells' own side padding is taken back, so the grid lines up with the search bar.
  grid: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    marginHorizontal: -SPACING.xs,
    rowGap: SPACING.sm,
  },
  cell: { paddingHorizontal: SPACING.xs },
  // Tiles in a row share its height, so a row of tiles reads as one even line.
  tile: { ...cardSurface(colors), flex: 1, overflow: 'hidden' as const },
});
