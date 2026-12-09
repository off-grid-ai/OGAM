/**
 * On a tablet, an iPad or a Samsung DeX window the app is not on a phone, so "this phone" reads wrong.
 * There it says "this device". A phone keeps "this phone". Only English is rewritten: a translated
 * catalog has its own word, and the swap never guesses another language's grammar.
 *
 * Only the phrases that mean the device the app runs on change. "a 16 GB phone" (a kind of phone) and
 * "phone number" stay as they are.
 */
const SWAPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b([Tt]his|[Yy]our|[Tt]he) phone\b/g, '$1 device'],
  [/\b(a bigger) phone\b/g, '$1 device'],
];

/** Readable props the JSX runtime also swaps: the same list the translation runtime reads. */
const TEXT_PROPS = ['title', 'placeholder', 'label', 'accessibilityLabel', 'accessibilityHint'] as const;

/** The text with "this phone", "your phone" and "the phone" said as "device". */
export function sayDevice(text: string): string {
  if (!text.includes('phone')) return text;
  return SWAPS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
}

type Props = Record<string, unknown>;

/**
 * An element's props with its text children and readable props said as "device". The same props
 * object comes back when nothing changes (a phone, another language, or no "phone" in the text), so
 * React sees exactly what it saw before.
 */
export function swapDeviceWords<P>(props: P, onWideWindow: boolean, english: boolean): P {
  if (!onWideWindow || !english || props == null || typeof props !== 'object') return props;
  const p = props as unknown as Props;
  // translate="no" keeps an element as written: what a person or a model wrote.
  if (p.translate === 'no') return props;
  let next: Props = p;
  const set = (key: string, value: unknown): void => {
    if (value === p[key]) return;
    if (next === p) next = { ...p };
    next[key] = value;
  };
  const children = p.children;
  if (typeof children === 'string') set('children', sayDevice(children));
  else if (Array.isArray(children) && children.some(c => typeof c === 'string')) {
    const swapped = children.map(c => (typeof c === 'string' ? sayDevice(c) : c));
    if (swapped.some((c, i) => c !== children[i])) set('children', swapped);
  }
  for (const key of TEXT_PROPS) if (typeof p[key] === 'string') set(key, sayDevice(p[key] as string));
  return next as unknown as P;
}
