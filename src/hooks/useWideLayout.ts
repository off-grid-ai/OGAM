import { useWindowDimensions } from 'react-native';

/** A window this wide or wider is a tablet, an iPad split, or a Samsung DeX window. */
export const WIDE_LAYOUT_MIN_WIDTH = 768;
/** The widest a reading column grows: chat, lists and settings stay easy to read on a big screen. */
export const READING_COLUMN_MAX_WIDTH = 840;

export interface WideLayout {
  wide: boolean;
  width: number;
  /** Side padding that centres a READING_COLUMN_MAX_WIDTH column in `available` points. */
  columnInset: (available: number) => number;
}

/** Live window size: iPad Split View, Stage Manager and DeX windows resize while the app runs. */
export function useWideLayout(): WideLayout {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT_MIN_WIDTH;
  return {
    wide,
    width,
    columnInset: (available: number) =>
      wide ? Math.max(0, Math.round((available - READING_COLUMN_MAX_WIDTH) / 2)) : 0,
  };
}
