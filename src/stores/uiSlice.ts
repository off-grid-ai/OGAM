/** Settings > UI: how the app looks and moves on this phone. */
export interface UiSlice {
  /** Text size in percent, on top of the phone's own font size. 100 is the default. */
  textSize: number;
  setTextSize: (percent: number) => void;
  /** The dots behind every screen. */
  backgroundDots: boolean;
  setBackgroundDots: (on: boolean) => void;
  /** Every animation in the app. Null follows the phone's reduce-motion setting until the person picks. */
  animations: boolean | null;
  setAnimations: (on: boolean) => void;
  /** Buttons press in, and the background lights up under a finger. */
  touchAnimations: boolean;
  setTouchAnimations: (on: boolean) => void;
}

export function createUiSlice(set: (state: Partial<UiSlice>) => void): UiSlice {
  return {
    textSize: 100,
    setTextSize: textSize => set({ textSize }),
    backgroundDots: true,
    setBackgroundDots: backgroundDots => set({ backgroundDots }),
    animations: null,
    setAnimations: animations => set({ animations }),
    touchAnimations: true,
    setTouchAnimations: touchAnimations => set({ touchAnimations }),
  };
}
