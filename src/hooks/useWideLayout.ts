import { useWindowDimensions } from 'react-native';

/** A window this wide or wider is a tablet, an iPad split, or a Samsung DeX window. */
export const WIDE_LAYOUT_MIN_WIDTH = 768;

export interface WideLayout {
  wide: boolean;
  width: number;
}

/**
 * Live window size: iPad Split View, Stage Manager and DeX windows resize while the app runs.
 * A wide window fills its width: screens lay out columns or grids, never a centred phone column.
 */
export function useWideLayout(): WideLayout {
  const { width } = useWindowDimensions();
  return { wide: width >= WIDE_LAYOUT_MIN_WIDTH, width };
}
