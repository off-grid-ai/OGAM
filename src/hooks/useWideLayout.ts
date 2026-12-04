import { useWindowDimensions } from 'react-native';

/** A window this wide or wider is a tablet, an iPad split, or a Samsung DeX window. */
export const WIDE_LAYOUT_MIN_WIDTH = 768;

/**
 * The window's short side must be this long too. A phone turned sideways is 780-930pt wide but only
 * 360-430pt tall: it is still a phone and keeps the phone layout (tab bar, one chat list, "this phone").
 * Every tablet, iPad window and DeX window is 600pt or more on its short side (Android's sw600dp line).
 */
export const WIDE_LAYOUT_MIN_SHORT_SIDE = 600;

/** One rule for every caller: a window is wide only when it is both wide and tall enough to be a tablet. */
export function isWideWindow(width: number, height: number): boolean {
  return width >= WIDE_LAYOUT_MIN_WIDTH && Math.min(width, height) >= WIDE_LAYOUT_MIN_SHORT_SIDE;
}

export interface WideLayout {
  wide: boolean;
  width: number;
  /** Taller than wide (an iPad held upright): side-by-side halves would be narrow, so stack instead. */
  portrait: boolean;
}

/**
 * Live window size: iPad Split View, Stage Manager and DeX windows resize while the app runs.
 * A wide window fills its width: screens lay out columns or grids, never a centred phone column.
 * A phone looks the same in landscape as in portrait.
 */
export function useWideLayout(): WideLayout {
  const { width, height } = useWindowDimensions();
  return { wide: isWideWindow(width, height), width, portrait: height > width };
}
