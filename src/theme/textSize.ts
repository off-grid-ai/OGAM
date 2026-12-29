import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { useAppStore } from '../stores/appStore';

/** The sizes Settings > UI offers, in percent. */
export const TEXT_SIZE = { min: 80, max: 150, step: 10, normal: 100 } as const;

/** The same styles with their text at `percent`. Spacing, icons and boxes keep their size. */
export function scaleTextStyles<T extends object>(styles: T, percent: number): T {
  if (percent === TEXT_SIZE.normal) return styles;
  const scaled = Object.entries(styles).map(([name, style]) => {
    if (!style || typeof style !== 'object') return [name, style];
    const next = { ...style };
    for (const key of ['fontSize', 'lineHeight'] as const) {
      if (typeof next[key] === 'number') next[key] = (next[key] * percent) / 100;
    }
    return [name, next];
  });
  return Object.fromEntries(scaled) as T;
}

/** The text size picked in Settings > UI, in percent. */
export const useTextSize = (): number => useAppStore(s => s.textSize);

/** For styles that need no theme colours: useThemedStyles already sizes the text of those that do. */
export function useTextSizedStyles<T extends StyleSheet.NamedStyles<T>>(styles: T): T {
  const percent = useTextSize();
  return useMemo(() => scaleTextStyles(styles, percent), [styles, percent]);
}

/** StyleSheet.create for text that follows Settings > UI > Size: `const useStyles = textSizedStyles({…})`. */
export function textSizedStyles<T extends StyleSheet.NamedStyles<T> | StyleSheet.NamedStyles<any>>(
  styles: T & StyleSheet.NamedStyles<any>,
): () => T {
  const base = StyleSheet.create(styles) as T;
  return function useSizedStyles() { return useTextSizedStyles(base as StyleSheet.NamedStyles<T>) as T; };
}
