/**
 * FeatureShowcase: the top of Home. Everything Off Grid AI does, free and Pro side by side, what you
 * have not tried first, as a grid of six with "See all" for the rest. Nothing moves by itself.
 *
 * showcaseFeatures is pure: its openers are plain functions, so the test reads which one each card
 * opens (identity), not whether a mock was called. The grid renders for real with the real theme.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import {
  FeatureShowcase,
  SHOWCASE_SHOWN,
  showcaseFeatures,
  type FeatureOpeners,
  type FeatureUse,
  type ShowcaseFeature,
} from '../../../src/screens/HomeScreen/components/FeatureShowcase';
import { mobileGuideTopics } from '../../../src/screens/GuideScreen/guideTopics';

const openers = (): FeatureOpeners => ({ boost: () => undefined, explain: () => undefined });
const fresh: FeatureUse = { imagesMade: 0, videosMade: 0, hasVoice: false, hasSpeech: false, showBoost: false };
const keys = (features: ShowcaseFeature[]) => features.map(f => f.key);
const MAC_KEYS = ['mac-clipboard', 'mac-dictation', 'mac-meetings', 'mac-models', 'mac-recall'];
/** Pro features on this phone. */
const PHONE_PRO_KEYS = ['improve', 'notes', 'sync', 'tools', 'vault', 'video', 'voice'];
const FREE_PHONE_KEYS = ['documents', 'image', 'speech'];
const sorted = (list: string[]) => [...list].sort();

describe('showcaseFeatures', () => {
  it('lists all twelve, free phone features first, when nothing has been tried', () => {
    const features = showcaseFeatures(fresh, openers());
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
    const features = showcaseFeatures({ ...fresh, showBoost: true }, { ...openers(), boost: () => opened.push('boost') });
    const boost = features.find(f => f.key === 'boost')!;
    expect(keys(features).indexOf('boost')).toBe(FREE_PHONE_KEYS.length);
    expect(boost.pro || boost.mac).toBeFalsy();
    boost.onPress();
    expect(opened).toEqual(['boost']);
    expect(keys(showcaseFeatures(fresh, openers()))).not.toContain('boost');
  });

  it('says videos are made on your computer only on a phone known to be too small for them', () => {
    const line = (phoneMakesVideo?: boolean) =>
      showcaseFeatures({ ...fresh, phoneMakesVideo }, openers()).find(f => f.key === 'video')!.line;
    expect(line(false)).toBe('Short videos, made on your computer.');
    expect(line(true)).toBe('Short videos, made on this phone.');
    expect(line(undefined)).toBe('Short videos, made on this phone.');
  });

  it('puts what you have tried last, keeping the order within each group', () => {
    const order = keys(showcaseFeatures(fresh, openers()));
    const features = showcaseFeatures(
      { imagesMade: 2, videosMade: 1, hasVoice: true, hasSpeech: true, showBoost: false },
      openers());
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

  it('opens the info guide on a page the guide has, from every card', () => {
    const explained: string[] = [];
    for (const feature of showcaseFeatures(fresh, { ...openers(), explain: topic => explained.push(topic) })) feature.onPress();
    expect(sorted(explained)).toEqual(sorted([
      ...['images', 'speech', 'documents', 'video', 'voice', 'tools', 'notes', 'improve', 'vault', 'sync'].map(id => `phone-${id}`),
      'computer', 'computer', 'phone-search', 'phone-meetings', 'phone-clipboard',
    ]));
    const pages = mobileGuideTopics().map(topic => topic.id);
    for (const topic of explained) expect(pages).toContain(topic);
  });

  it('returns cards without the internal tried flag', () => {
    for (const feature of showcaseFeatures(fresh, openers())) {
      expect(feature).not.toHaveProperty('tried');
    }
  });
});

describe('FeatureShowcase', () => {
  const all = () => showcaseFeatures(fresh, openers());
  const cardKeys = (view: ReturnType<typeof render>) =>
    view.queryAllByTestId(/^feature-showcase-(?!see-all$)[a-z-]+$/).map(n => n.props.testID.replace('feature-showcase-', '')).filter(k => !k.endsWith('-pro'));

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders nothing when there is nothing to show', () => {
    const view = render(<FeatureShowcase features={[]} />);
    expect(view.queryByTestId('feature-showcase')).toBeNull();
  });

  it('shows the kicker and a card per feature with its words; Pro is a quiet PRO label', () => {
    const features = all();
    const view = render(<FeatureShowcase features={features} />);
    fireEvent.press(view.getByTestId('feature-showcase-see-all'));
    expect(view.getByText('What you can do')).toBeTruthy();
    const card = (key: string) => view.getByTestId(`feature-showcase-${key}`);
    const of = (key: string) => features.find(f => f.key === key)!;
    // A free phone card: its words, no label.
    expect(card('image')).toHaveTextContent(`${of('image').title}${of('image').line}`);
    expect(card('image').props.accessibilityLabel).toBe(`${of('image').title} ${of('image').line}`);
    const badge = (key: string) => view.queryByTestId(`feature-showcase-${key}-pro`);
    expect(badge('image')).toBeNull();
    expect(badge('video')).toHaveTextContent('PRO');
    expect(card('video').props.accessibilityLabel).toBe(`${of('video').title} ${of('video').line} Pro.`);
    expect(badge('mac-models')).toBeNull();
    expect(card('mac-models').props.accessibilityLabel).toBe(`${of('mac-models').title} ${of('mac-models').line} On your computer.`);
    expect(badge('mac-recall')).toBeTruthy();
    expect(card('mac-recall').props.accessibilityLabel).toMatch(/ On your computer\. Pro\.$/);
    // A title may run to four lines: the phone's grid card is narrow, and a title cut mid-word says less.
    expect(view.getByText(of('mac-dictation').title).props.numberOfLines).toBe(4);
    // No pips: the grid is the whole list.
    expect(view.queryAllByRole('tab')).toHaveLength(0);
  });

  it('runs the card\'s opener when you press it', () => {
    const opened: string[] = [];
    const features = showcaseFeatures(fresh, { ...openers(), explain: topic => opened.push(topic) });
    const view = render(<FeatureShowcase features={features} />);
    fireEvent.press(view.getByTestId('feature-showcase-documents'));
    expect(opened).toEqual(['phone-documents']);
  });

  it('shows six first; See all opens the rest in place and Show fewer folds them back', () => {
    const features = all();
    expect(features.length).toBeGreaterThan(SHOWCASE_SHOWN);
    const view = render(<FeatureShowcase features={features} />);
    expect(cardKeys(view)).toEqual(keys(features).slice(0, SHOWCASE_SHOWN));
    expect(view.getByText(`See all ${features.length}`)).toBeTruthy();

    fireEvent.press(view.getByTestId('feature-showcase-see-all'));
    expect(cardKeys(view)).toEqual(keys(features));

    fireEvent.press(view.getByText('Show fewer'));
    expect(cardKeys(view)).toEqual(keys(features).slice(0, SHOWCASE_SHOWN));
  });

  it('two cards and their gap never add up to more than the row, so the second stays beside the first', () => {
    // 311.64 points: Home's left column on an open Pixel Fold, where the cards stood one under another.
    const features = all();
    const view = render(<FeatureShowcase features={features} />);
    const grid = view.getByTestId('showcase-grid');
    fireEvent(grid, 'layout', { nativeEvent: { layout: { width: 311.64, height: 400, x: 0, y: 0 } } });
    const width = StyleSheet.flatten(view.getByTestId(`feature-showcase-${features[0].key}`).props.style).width;
    expect(width).toBe(Math.floor(width));
    expect(2 * width + StyleSheet.flatten(grid.props.style).gap).toBeLessThan(311.64);
    expect(2 * width).toBeGreaterThan(300);
  });

  it('a row measured half a point too wide still holds two cards', () => {
    // 312 reported, 311.5 there: the web preview at an open foldable's size showed one column.
    const features = all();
    const view = render(<FeatureShowcase features={features} />);
    const grid = view.getByTestId('showcase-grid');
    fireEvent(grid, 'layout', { nativeEvent: { layout: { width: 312, height: 400, x: 0, y: 0 } } });
    const width = StyleSheet.flatten(view.getByTestId(`feature-showcase-${features[0].key}`).props.style).width;
    expect(2 * width + StyleSheet.flatten(grid.props.style).gap).toBeLessThanOrEqual(311.5);
  });

  it('See all held by the screen stays open when the grid is mounted anew (phone and wide layouts)', () => {
    const features = all();
    const Screen = ({ layout }: { layout: string }) => {
      const [showAll, setShowAll] = React.useState(false);
      return <FeatureShowcase key={layout} features={features} showAll={showAll} onShowAllChange={setShowAll} />;
    };
    const view = render(<Screen layout="phone" />);
    fireEvent.press(view.getByTestId('feature-showcase-see-all'));
    view.rerender(<Screen layout="wide" />);
    expect(cardKeys(view)).toEqual(keys(features));
    fireEvent.press(view.getByText('Show fewer'));
    expect(cardKeys(view)).toEqual(keys(features).slice(0, SHOWCASE_SHOWN));
  });

  it('six or fewer: every card shows and there is no See all', () => {
    const features = all().slice(0, SHOWCASE_SHOWN);
    const view = render(<FeatureShowcase features={features} />);
    expect(cardKeys(view)).toEqual(keys(features));
    expect(view.queryByTestId('feature-showcase-see-all')).toBeNull();
  });

  it('nothing moves by itself: the same cards after a long wait', () => {
    jest.useFakeTimers();
    const features = all();
    const view = render(<FeatureShowcase features={features} />);
    const before = cardKeys(view);
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(cardKeys(view)).toEqual(before);
  });
});
