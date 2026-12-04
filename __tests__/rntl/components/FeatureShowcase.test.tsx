/**
 * FeatureShowcase: the top of Home. Everything Off Grid AI does, free and Pro side by side, what you
 * have not tried first, in a row of cards that moves on by itself and has pips to jump.
 *
 * showcaseFeatures is pure: its openers are plain functions, so the test reads which one each card
 * opens (identity), not whether a mock was called. The carousel renders for real with the real theme.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AppState, Dimensions, ScrollView, StyleSheet } from 'react-native';
import { SPACING } from '../../../src/constants';
import {
  FeatureShowcase,
  showcaseFeatures,
  type FeatureOpeners,
  type FeatureUse,
  type ShowcaseFeature,
} from '../../../src/screens/HomeScreen/components/FeatureShowcase';

const opener = () => () => undefined;
const openers = (): FeatureOpeners => ({
  image: opener(),
  video: opener(),
  voice: opener(),
  speech: opener(),
  documents: opener(),
  sync: opener(),
  tools: opener(),
  notes: opener(),
  improve: opener(),
  vault: opener(),
  pro: opener(),
  desktop: opener(),
  boost: opener(),
  explain: () => undefined,
});
const fresh: FeatureUse = { imagesMade: 0, videosMade: 0, hasVoice: false, hasSpeech: false, showBoost: false };
const keys = (features: ShowcaseFeature[]) => features.map(f => f.key);
const MAC_KEYS = ['mac-clipboard', 'mac-dictation', 'mac-meetings', 'mac-models', 'mac-recall'];
/** Pro features on this phone: without Pro their cards open their page in the info guide. */
const PHONE_PRO_KEYS = ['improve', 'notes', 'sync', 'tools', 'vault', 'video', 'voice'];
const FREE_PHONE_KEYS = ['documents', 'image', 'speech'];
const sorted = (list: string[]) => [...list].sort();

describe('showcaseFeatures', () => {
  it('lists all twelve, free phone features first, when nothing has been tried', () => {
    const features = showcaseFeatures(fresh, openers(), true);
    expect(sorted(keys(features))).toEqual(sorted([...FREE_PHONE_KEYS, ...PHONE_PRO_KEYS, ...MAC_KEYS]));
    expect(sorted(features.filter(f => f.mac).map(f => f.key))).toEqual(MAC_KEYS);
    expect(sorted(features.filter(f => f.pro && !f.mac).map(f => f.key))).toEqual(PHONE_PRO_KEYS);
    expect(sorted(keys(features).slice(0, FREE_PHONE_KEYS.length))).toEqual(FREE_PHONE_KEYS);
    // Every card says what you get and the first step.
    for (const feature of features) {
      expect(feature.title.length).toBeGreaterThan(0);
      expect(feature.line.length).toBeGreaterThan(0);
    }
  });

  it('offers the private cloud with the free phone features while the promo is open, and opens its page', () => {
    const opened: string[] = [];
    const features = showcaseFeatures({ ...fresh, showBoost: true }, { ...openers(), boost: () => opened.push('boost') }, false);
    const boost = features.find(f => f.key === 'boost')!;
    expect(keys(features).indexOf('boost')).toBe(FREE_PHONE_KEYS.length);
    expect(boost.pro || boost.mac).toBeFalsy();
    boost.onPress();
    expect(opened).toEqual(['boost']);
    expect(keys(showcaseFeatures(fresh, openers(), false))).not.toContain('boost');
  });

  it('puts what you have tried last, keeping the order within each group', () => {
    const order = keys(showcaseFeatures(fresh, openers(), true));
    const features = showcaseFeatures(
      { imagesMade: 2, videosMade: 1, hasVoice: true, hasSpeech: true, showBoost: false },
      openers(),
      true,
    );
    const tried = ['image', 'video', 'voice', 'speech'];
    const free = (key: string) => FREE_PHONE_KEYS.includes(key);
    const inOrder = (test: (key: string) => boolean) => order.filter(test);
    // Free phone features lead, then Pro and Mac; inside each group, what has not been tried first.
    expect(keys(features)).toEqual([
      ...inOrder(key => free(key) && !tried.includes(key)),
      ...inOrder(key => free(key) && tried.includes(key)),
      ...inOrder(key => !free(key) && !tried.includes(key)),
      ...inOrder(key => !free(key) && tried.includes(key)),
    ]);
  });

  it('with Pro: a phone card opens its own feature, a Mac card opens the Desktop page', () => {
    const open = openers();
    const features = showcaseFeatures(fresh, open, true);
    for (const feature of features) {
      const expected = feature.mac ? open.desktop : open[feature.key as keyof FeatureOpeners];
      expect(feature.onPress).toBe(expected);
    }
    expect(features.filter(f => f.onPress === open.pro)).toHaveLength(0);
  });

  it('without Pro: phone Pro cards explain themselves in the info guide; Mac cards still open the Desktop page', () => {
    const explained: string[] = [];
    const open = { ...openers(), explain: (topic: string) => explained.push(topic) };
    const features = showcaseFeatures(fresh, open, false);
    for (const key of PHONE_PRO_KEYS) features.find(f => f.key === key)!.onPress();
    expect(sorted(explained)).toEqual(sorted(PHONE_PRO_KEYS.map(key => `phone-${key}`)));
    expect(features.filter(f => f.onPress === open.pro)).toHaveLength(0);
    expect(sorted(features.filter(f => f.onPress === open.desktop).map(f => f.key))).toEqual(MAC_KEYS);
    for (const key of ['image', 'speech', 'documents'] as const) {
      expect(features.find(f => f.key === key)!.onPress).toBe(open[key]);
    }
  });

  it('returns cards without the internal tried flag', () => {
    for (const feature of showcaseFeatures(fresh, openers(), false)) {
      expect(feature).not.toHaveProperty('tried');
    }
  });
});

describe('FeatureShowcase', () => {
  /** Which pip reads as selected, from what a screen reader is told. */
  const selectedPip = (view: ReturnType<typeof render>) =>
    view.getAllByRole('tab').findIndex(tab => tab.findAll(n => n.props.accessibilityState?.selected === true).length > 0);

  const sample = (): ShowcaseFeature[] => showcaseFeatures(fresh, openers(), true).slice(0, 4);

  /** A scroll event at a horizontal offset, as the native scroller sends it. */
  const scrollAt = (x: number) => ({ nativeEvent: { contentOffset: { x, y: 0 } } });

  /** How wide a card is in a row this wide: the row less its margins and the peek. */
  const cardIn = (frame: number) => frame - SPACING.xl * 2 - 28;
  /** Where card i starts in a row this wide: a card plus a gap per card before it. */
  const placeOf = (i: number, frame: number) => i * (cardIn(frame) + SPACING.sm);
  /** How wide the row's content is with these cards: margins, the peek, the cards and their gaps. */
  const contentOf = (cards: number, frame: number) =>
    SPACING.xl * 2 + 28 + cards * cardIn(frame) + (cards - 1) * SPACING.sm;
  /** The row of cards the phone scrolls. */
  const theRow = (view: ReturnType<typeof render>) =>
    view.UNSAFE_getAllByProps({ horizontal: true, decelerationRate: 'fast' })[0];
  /** The row's own frame, as the phone lays it out: the window's width, full bleed. */
  const frameLaid = (view: ReturnType<typeof render>, frame: number) =>
    act(() => {
      row.frame = frame;
      fireEvent(theRow(view), 'layout', {
        nativeEvent: { layout: { width: frame, height: 80, x: 0, y: 0 } },
      });
    });
  /** The row's cards laid out at a frame's width, a moment after the frame itself. */
  const cardsLaid = (view: ReturnType<typeof render>, cards: number, frame: number) =>
    act(() => {
      row.content = contentOf(cards, frame);
      fireEvent(theRow(view), 'contentSizeChange', row.content, 80);
    });

  // The row on a phone answers scrollTo with scroll events at the new offset, and the pip follows
  // those. Jest's ScrollView stands still, so here it reports the offset it was asked to reach, and,
  // like the native row, stops at the end of its content once the test has laid the row out.
  let row: { frame: number; content: number };
  /** Every offset the row actually reached, oldest first. */
  let reached: number[];
  // The app is in front, as when Home is on screen. Jest's AppState has no state of its own, so the
  // test holds it and hands each change to whoever listens, as the phone does.
  let appListeners: Array<(state: string) => void>;
  const appGoes = (state: 'active' | 'background') =>
    act(() => {
      Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
      appListeners.forEach(listener => listener(state));
    });
  beforeEach(() => {
    row = { frame: 0, content: Infinity };
    reached = [];
    appListeners = [];
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
      appListeners.push(listener);
      return { remove: () => { appListeners = appListeners.filter(l => l !== listener); } };
    }) as never);
    jest
      .spyOn(ScrollView.prototype, 'scrollTo')
      .mockImplementation(function (this: ScrollView, options?: { x?: number } | number) {
        const asked = typeof options === 'object' ? options?.x ?? 0 : 0;
        const x = Math.min(asked, Math.max(0, row.content - row.frame));
        reached.push(x);
        this.props.onScroll?.({ nativeEvent: { contentOffset: { x, y: 0 } } } as never);
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('renders nothing when there is nothing to show', () => {
    const view = render(<FeatureShowcase features={[]} active />);
    expect(view.queryByTestId('feature-showcase')).toBeNull();
  });

  it('shows the kicker, a card per feature with its words and Pro badge, and a pip per card', () => {
    const features = showcaseFeatures(fresh, openers(), true);
    const view = render(<FeatureShowcase features={features} active={false} />);
    expect(view.getByText('What you can do')).toBeTruthy();
    const card = (key: string) => view.getByTestId(`feature-showcase-${key}`);
    const of = (key: string) => features.find(f => f.key === key)!;
    // A free phone card: its words, no badge.
    expect(card('image')).toHaveTextContent(`${of('image').title}${of('image').line}`);
    expect(card('image').props.accessibilityLabel).toBe(`${of('image').title} ${of('image').line}`);
    // Pro is a crown badge on the corner, not a line of text; a computer card needs no badge (its icon
    // says computer). Both still say so to a screen reader.
    const badge = (key: string) => view.queryByTestId(`feature-showcase-${key}-pro`);
    expect(view.queryByText(/^(Pro|On your computer|On your computer · Pro)$/)).toBeNull();
    expect(badge('image')).toBeNull();
    expect(badge('video')).toBeTruthy();
    expect(card('video').props.accessibilityLabel).toBe(`${of('video').title} ${of('video').line} Pro.`);
    expect(badge('mac-models')).toBeNull();
    expect(card('mac-models').props.accessibilityLabel).toBe(`${of('mac-models').title} ${of('mac-models').line} On your computer.`);
    expect(badge('mac-recall')).toBeTruthy();
    expect(card('mac-recall').props.accessibilityLabel).toMatch(/ On your computer\. Pro\.$/);
    // A title may run to two lines, not be cut at one.
    expect(view.getByText(of('mac-dictation').title).props.numberOfLines).toBe(2);
    expect(view.getAllByRole('tab')).toHaveLength(features.length);
    expect(selectedPip(view)).toBe(0);
  });

  it('runs the card\'s opener when you press it', () => {
    const opened: string[] = [];
    const features = showcaseFeatures(fresh, { ...openers(), documents: () => opened.push('documents') }, true);
    const view = render(<FeatureShowcase features={features} active={false} />);
    fireEvent.press(view.getByTestId('feature-showcase-documents'));
    expect(opened).toEqual(['documents']);
  });

  it('one card: no pips', () => {
    const view = render(<FeatureShowcase features={sample().slice(0, 1)} active />);
    expect(view.getByTestId('feature-showcase-image')).toBeTruthy();
    expect(view.queryAllByRole('tab')).toHaveLength(0);
  });

  it('ignores a tap on a card while the row is still moving, and opens it once the row is still', () => {
    jest.useFakeTimers();
    const opened: string[] = [];
    const features = showcaseFeatures(fresh, { ...openers(), documents: () => opened.push('documents') }, true);
    const view = render(<FeatureShowcase features={features} active={false} />);
    const scroller = view.UNSAFE_getByProps({ horizontal: true });
    act(() => { fireEvent.scroll(scroller, scrollAt(10)); });
    fireEvent.press(view.getByTestId('feature-showcase-documents'));
    expect(opened).toEqual([]);
    act(() => { jest.advanceTimersByTime(300); });
    fireEvent.press(view.getByTestId('feature-showcase-documents'));
    expect(opened).toEqual(['documents']);
  });

  it('shares the pip row between the pips, each up to 44 pt wide', () => {
    const view = render(<FeatureShowcase features={sample()} active={false} />);
    const widthOf = () => view.getAllByRole('tab').map(tab => StyleSheet.flatten(tab.props.style)?.width);
    const layOut = (width: number) =>
      act(() => { fireEvent(view.UNSAFE_getByProps({ accessibilityRole: 'tablist' }), 'layout', { nativeEvent: { layout: { width, height: 44, x: 0, y: 0 } } }); });
    layOut(100);
    expect(widthOf()).toEqual([25, 25, 25, 25]);
    layOut(400);
    expect(widthOf()).toEqual([44, 44, 44, 44]);
  });

  it('a pip jumps to its card', () => {
    const view = render(<FeatureShowcase features={sample()} active={false} />);
    fireEvent.press(view.getAllByRole('tab')[2]);
    expect(selectedPip(view)).toBe(2);
  });

  /** Sets the window, as a turn or a resized window does. */
  const upright = Dimensions.get('window');
  const setWindow = (width: number, height: number) =>
    act(() => {
      (Dimensions as unknown as { set: (d: object) => void }).set({ window: { ...upright, width, height } });
    });

  it('turning the phone keeps the card in view: the row moves to that card at the new width', () => {
    try {
      setWindow(390, 844);
      const view = render(<FeatureShowcase features={sample()} active={false} />);
      frameLaid(view, 390);
      cardsLaid(view, 4, 390);
      fireEvent.press(view.getAllByRole('tab')[2]);
      setWindow(844, 390);
      frameLaid(view, 844);
      cardsLaid(view, 4, 844);
      expect(reached[reached.length - 1]).toBe(placeOf(2, 844));
      expect(selectedPip(view)).toBe(2);
    } finally {
      setWindow(upright.width, upright.height);
    }
  });

  it('turning the phone while the row moves to a card lands on that card once the wider cards are laid out', () => {
    try {
      setWindow(390, 844);
      const view = render(<FeatureShowcase features={sample()} active={false} />);
      frameLaid(view, 390);
      cardsLaid(view, 4, 390);
      // The pip was pressed and the row is on its way to card 2 when the phone turns.
      fireEvent.press(view.getAllByRole('tab')[2]);
      setWindow(844, 390);
      // The frame takes the new width first, while the cards inside still have the old one: the old,
      // shorter content ends before where card 2 starts at the new width.
      frameLaid(view, 844);
      expect(row.content - row.frame).toBeLessThan(placeOf(2, 844));
      cardsLaid(view, 4, 844);
      expect(reached[reached.length - 1]).toBe(placeOf(2, 844));
      expect(selectedPip(view)).toBe(2);
    } finally {
      setWindow(upright.width, upright.height);
    }
  });

  it('a window that grows into the grid and back comes back to the card it was on', () => {
    try {
      setWindow(844, 390);
      const view = render(<FeatureShowcase features={sample()} active={false} />);
      frameLaid(view, 844);
      cardsLaid(view, 4, 844);
      fireEvent.press(view.getAllByRole('tab')[2]);
      // A DeX window made taller, same width: now tablet-sized, so every card shows at once in a grid.
      setWindow(844, 650);
      expect(view.queryAllByRole('tab')).toHaveLength(0);
      setWindow(844, 390);
      // A new row: it lays out its frame and its cards before it can reach a card past the first.
      row = { frame: 0, content: 0 };
      frameLaid(view, 844);
      cardsLaid(view, 4, 844);
      expect(reached[reached.length - 1]).toBe(placeOf(2, 844));
      expect(selectedPip(view)).toBe(2);
    } finally {
      setWindow(upright.width, upright.height);
    }
  });

  it('moves on by itself while Home is in view, wrapping after the last card', () => {
    jest.useFakeTimers();
    const view = render(<FeatureShowcase features={sample()} active />);
    expect(selectedPip(view)).toBe(0);
    act(() => { jest.advanceTimersToNextTimer(); });
    expect(selectedPip(view)).toBe(1);
    act(() => { jest.advanceTimersToNextTimer(3); });
    expect(selectedPip(view)).toBe(0);
  });

  it('holds still while the app is away, and waits a full turn after you come back', () => {
    jest.useFakeTimers();
    const view = render(<FeatureShowcase features={sample()} active />);
    appGoes('background');
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(selectedPip(view)).toBe(0);
    appGoes('active');
    // No card change the moment you return: the wait starts again.
    act(() => { jest.advanceTimersByTime(100); });
    expect(selectedPip(view)).toBe(0);
    act(() => { jest.advanceTimersToNextTimer(); });
    expect(selectedPip(view)).toBe(1);
    view.unmount();
    expect(appListeners).toHaveLength(0);
  });

  it('stays put while Home is not in view', () => {
    jest.useFakeTimers();
    const view = render(<FeatureShowcase features={sample()} active={false} />);
    act(() => { jest.advanceTimersToNextTimer(2); });
    expect(selectedPip(view)).toBe(0);
  });

  it('loops: a swipe on past the last card goes to the first, back past the first goes to the last', () => {
    const view = render(<FeatureShowcase features={sample()} active={false} />);
    const scroller = view.UNSAFE_getByProps({ horizontal: true });
    const step = scroller.props.snapToInterval as number;
    // Back past the first card.
    act(() => { fireEvent(scroller, 'scrollBeginDrag', scrollAt(0)); });
    act(() => { fireEvent(scroller, 'scrollEndDrag', scrollAt(-20)); });
    expect(selectedPip(view)).toBe(3);
    // On past the last card.
    act(() => { fireEvent(scroller, 'scrollBeginDrag', scrollAt(step * 3)); });
    act(() => { fireEvent(scroller, 'scrollEndDrag', scrollAt(step * 3 + 20)); });
    expect(selectedPip(view)).toBe(0);
    // A swipe in the middle leaves the snap to settle it.
    act(() => { fireEvent(scroller, 'scrollBeginDrag', scrollAt(step)); });
    act(() => { fireEvent(scroller, 'scrollEndDrag', scrollAt(step + 20)); });
    expect(selectedPip(view)).toBe(0);
  });

  it('stops while you swipe, settles on the card you land on, then moves on again', () => {
    jest.useFakeTimers();
    const view = render(<FeatureShowcase features={sample()} active />);
    const scroller = view.UNSAFE_getByProps({ horizontal: true });
    act(() => { fireEvent(scroller, 'scrollBeginDrag', scrollAt(0)); });
    act(() => { jest.advanceTimersToNextTimer(2); });
    expect(selectedPip(view)).toBe(0);

    // Land on the third card: its offset is two steps of the snap interval.
    const step = scroller.props.snapToInterval as number;
    act(() => { fireEvent(scroller, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: step * 2, y: 0 } } }); });
    expect(selectedPip(view)).toBe(2);
    act(() => { jest.advanceTimersToNextTimer(); });
    expect(selectedPip(view)).toBe(3);
  });
});
