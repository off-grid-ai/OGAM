import { useWindowDimensions } from 'react-native';

/** A window this wide or wider is a tablet, an iPad split, or a Samsung DeX window. */
export const WIDE_LAYOUT_MIN_WIDTH = 768;

export interface WideLayout {
  wide: boolean;
  width: number;
  /** Taller than wide (an iPad held upright): side-by-side halves would be narrow, so stack instead. */
  portrait: boolean;
}

/**
 * Live window size: iPad Split View, Stage Manager and DeX windows resize while the app runs.
 * A wide window fills its width: screens lay out columns or grids, never a centred phone column.
 */
export function useWideLayout(): WideLayout {
  const { width, height } = useWindowDimensions();
  return { wide: width >= WIDE_LAYOUT_MIN_WIDTH, width, portrait: height > width };
}
