import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_FEATURE_SWITCHES,
  FEATURE_NAMES,
  type FeatureSwitches,
} from '@offgrid/features';
import {
  AppState,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { ScrollView } from '../../../components/ScrollView';
import { useIsFocused } from '@react-navigation/native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import IconMC from 'react-native-vector-icons/MaterialCommunityIcons';
import { AnimatedPressable } from '../../../components/AnimatedPressable';
import { useTheme, useThemedStyles } from '../../../theme';
import type { ThemeColors } from '../../../theme';
import { cardSurface } from '../../../theme/surface';
import { SPACING, TYPOGRAPHY, RADIUS } from '../../../constants';
import { useWideLayout } from '../../../hooks/useWideLayout';
import { boostPromoCopy } from '@offgrid/models';

const BOOST_COPY = boostPromoCopy('phone');

export interface ShowcaseFeature {
  key: string;
  icon: string;
  /** What you get, in a few words. */
  title: string;
  /** The first step, in one line. */
  line: string;
  /** Part of Pro: the card says so, and opens Pro for someone without it. */
  pro?: boolean;
  /** Lives in Off Grid AI Desktop: the card says so, and opens the Mac app's page. */
  mac?: boolean;
  onPress: () => void;
}

/** How long each card stays before the carousel moves on. */
// Slow enough to read a card and look away; a fast turn read as a rotating ad (hand test 82).
const SHOWCASE_MS = 8000;
const PEEK = 28;
/** The narrowest a card gets in the wide grid. */
const GRID_CARD_MIN = 240;

export interface FeatureUse {
  imagesMade: number;
  videosMade: number;
  hasVoice: boolean;
  hasSpeech: boolean;
  /** The private cloud offer still open (not closed on Models). */
  showBoost: boolean;
}

export interface FeatureOpeners {
  image: () => void;
  video: () => void;
  voice: () => void;
  speech: () => void;
  documents: () => void;
  sync: () => void;
  tools: () => void;
  notes: () => void;
  /** Where Improve can be tried on this phone (Notes' Improve this paragraph). */
  improve: () => void;
  vault: () => void;
  pro: () => void;
  desktop: () => void;
  /** The private cloud offer page. */
  boost: () => void;
  /** The info guide's page on one topic: what it does, and Get Pro from there. */
  explain: (topicId: string) => void;
}

/** The info guide's page for each phone Pro card: without Pro, a card explains before it sells. */
const SHOWCASE_GUIDE_TOPIC: Record<string, string> = {
  video: 'phone-video',
  voice: 'phone-voice',
  tools: 'phone-tools',
  notes: 'phone-notes',
  improve: 'phone-improve',
  vault: 'phone-vault',
  sync: 'phone-sync',
};

/** Cards of a feature that can be turned off in Settings: off, the card is gone. */
const SWITCHED_BY: Record<string, keyof FeatureSwitches> = {
  image: 'images',
  speech: 'dictation',
  video: 'video',
  voice: 'voiceMode',
  'mac-dictation': 'dictation',
  tools: 'assistant',
  notes: 'notes',
  improve: 'scribe',
  vault: 'vault',
  'mac-recall': 'day',
  'mac-meetings': 'meetings',
  'mac-clipboard': 'clipboard',
};

/**
 * Everything Off Grid AI does, free and Pro side by side, in the words of what you get. Home is the
 * one place Pro is offered (brand Mobile profile), so a Pro card opens Pro for someone without it.
 * What you have not tried comes first.
 */
export function showcaseFeatures(
  use: FeatureUse,
  open: FeatureOpeners,
  isPro: boolean,
  switches: FeatureSwitches = DEFAULT_FEATURE_SWITCHES,
): ShowcaseFeature[] {
  // What you get, in plain words, across the phone, Pro and the Mac app. What this phone does free
  // comes first, so the row reads as discovery before any Pro or Mac card (hand test 82). Copy in
  // Mac's voice: the outcome first, nothing to unlock (Mac, 2026-11-06).
  const all: Array<ShowcaseFeature & { tried: boolean }> = [
    {
      key: 'image',
      icon: 'image',
      tried: use.imagesMade > 0,
      title: 'Describe a picture and watch it appear.',
      line: 'Made on this phone, with no internet.',
      onPress: open.image,
    },
    {
      key: 'speech',
      icon: 'mic',
      tried: use.hasSpeech,
      title: 'Talk instead of typing.',
      line: 'Your words turn to text right here.',
      onPress: open.speech,
    },
    {
      key: 'documents',
      icon: 'file-text',
      tried: false,
      title: 'Ask your own files.',
      line: 'Add a PDF to a project, then ask it.',
      onPress: open.documents,
    },
    ...(use.showBoost
      ? [
          {
            key: 'boost',
            icon: 'cloud',
            tried: false,
            title: BOOST_COPY.title,
            line: BOOST_COPY.line,
            onPress: open.boost,
          },
        ]
      : []),
    {
      key: 'video',
      icon: 'film',
      pro: true,
      tried: use.videosMade > 0,
      title: 'Turn a line into a clip.',
      line: 'Short videos, made on this phone.',
      onPress: open.video,
    },
    {
      key: 'mac-models',
      icon: 'monitor',
      mac: true,
      tried: false,
      title: 'Smarter answers from your computer.',
      line: 'Your phone uses its bigger models.',
      onPress: open.desktop,
    },
    {
      key: 'voice',
      icon: 'volume-2',
      pro: true,
      tried: use.hasVoice,
      title: 'Hear every answer.',
      line: 'Replies read aloud in a voice you pick.',
      onPress: open.voice,
    },
    {
      key: 'mac-dictation',
      icon: 'type',
      mac: true,
      pro: true,
      tried: false,
      title: 'Talk, and it types where you are.',
      line: 'Hold one shortcut in any app on your computer.',
      onPress: open.desktop,
    },
    {
      key: 'tools',
      icon: 'calendar',
      pro: true,
      tried: false,
      title: 'Have it draft your emails.',
      line: 'It writes them. You check and send.',
      onPress: open.tools,
    },
    {
      key: 'notes',
      icon: 'file-text',
      pro: true,
      tried: false,
      title: 'Notes that stay on your phone.',
      line: 'Folders, headings with /, and help rewriting.',
      onPress: open.notes,
    },
    {
      key: 'improve',
      icon: 'edit-3',
      pro: true,
      tried: false,
      title: 'Clearer writing in any app.',
      line: 'Share your text to Off Grid AI. It comes back better.',
      onPress: open.improve,
    },
    {
      key: 'vault',
      icon: 'lock',
      pro: true,
      tried: false,
      title: 'Your passwords, locked on this phone.',
      line: 'Open with your face or fingerprint.',
      onPress: open.vault,
    },
    {
      key: 'mac-recall',
      icon: 'search',
      mac: true,
      pro: true,
      tried: false,
      title: 'Find anything that was on your screen.',
      line: 'Search what your computer saw, meetings too.',
      onPress: open.desktop,
    },
    {
      key: 'sync',
      icon: 'refresh-cw',
      pro: true,
      tried: false,
      title: FEATURE_NAMES.sync,
      line: 'Start on your computer, finish here.',
      onPress: open.sync,
    },
    {
      key: 'mac-meetings',
      icon: 'users',
      mac: true,
      pro: true,
      tried: false,
      title: 'Meetings, written up for you.',
      line: 'With Off Grid AI on your Mac: recorded and written up there.',
      onPress: open.desktop,
    },
    {
      key: 'mac-clipboard',
      icon: 'clipboard',
      mac: true,
      pro: true,
      tried: false,
      title: 'Everything you copy, saved.',
      line: 'Paste any of it back on your computer.',
      onPress: open.desktop,
    },
  ];
  // Free phone features lead, then Pro and Mac; inside each group, what has not been tried yet first.
  const isFree = (f: { pro?: boolean; mac?: boolean }) => !f.pro && !f.mac;
  const shown = all.filter(
    f => !(f.key in SWITCHED_BY) || switches[SWITCHED_BY[f.key]],
  );
  const ordered = [
    ...shown.filter(f => isFree(f) && !f.tried),
    ...shown.filter(f => isFree(f) && f.tried),
    ...shown.filter(f => !isFree(f) && !f.tried),
    ...shown.filter(f => !isFree(f) && f.tried),
  ];
  return ordered.map(({ tried: _tried, ...feature }) => {
    // A Mac feature opens the Mac app's page. Without Pro, a phone Pro feature opens its page in the
    // info guide, which says what it does and offers Pro from there (Mac, 2026-11-18).
    const topic = SHOWCASE_GUIDE_TOPIC[feature.key];
    const explain = !feature.mac && feature.pro && !isPro;
    return {
      ...feature,
      onPress: explain
        ? topic
          ? () => open.explain(topic)
          : open.pro
        : feature.onPress,
    };
  });
}

/**
 * The top of Home: a row of cards you can swipe, moving on by itself every few seconds while Home is
 * in view and you are not touching it. Pips show where you are and jump to a card.
 */
export const FeatureShowcase: React.FC<{
  features: ShowcaseFeature[];
  active: boolean;
}> = ({ features, active: uncovered }) => {
  // Home's focus is read here, so a tab switch re-renders only the row, not all of Home.
  const active = useIsFocused() && uncovered;
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { width: windowWidth } = useWindowDimensions();
  // A wide window (iPad, DeX) has room for every card at once: a grid, nothing hidden behind a swipe.
  const { wide } = useWideLayout();
  const [gridWidth, setGridWidth] = useState(0);
  // The row's own width, not the window's: on an iPad or a DeX window Home sits in a reading column.
  const [frameWidth, setFrameWidth] = useState(0);
  const cardWidth = (frameWidth || windowWidth) - SPACING.xl * 2 - PEEK;
  const step = cardWidth + SPACING.sm;
  const scroller = useRef<ScrollView>(null);
  const [index, setIndex] = useState(0);
  const [touching, setTouching] = useState(false);
  // The card in view, read by the timer and the drag handlers without restarting the timer.
  const indexRef = useRef(0);
  const dragStartX = useRef(0);
  // Until when the row counts as moving: a tap then would open whatever card passes under the finger.
  const movingUntil = useRef(0);
  const [rowWidth, setRowWidth] = useState(0);
  // Any touch, and coming back to the app, restarts the wait, so the card never changes just before a
  // tap (hand test 88: a timer overdue while the app was away fired on return and swapped the card).
  const [holdSince, setHoldSince] = useState(0);
  const hold = useCallback(() => setHoldSince(Date.now()), []);
  const [appActive, setAppActive] = useState(
    AppState.currentState === 'active',
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      setAppActive(state === 'active');
      if (state === 'active') hold();
    });
    return () => sub.remove();
  }, [hold]);
  const last = features.length - 1;

  const jumpTo = useCallback(
    (i: number) => {
      indexRef.current = i;
      scroller.current?.scrollTo({ x: i * step, animated: true });
    },
    [step],
  );

  // A new card width (the phone turned, a window resized) moves every card, and a window that grows
  // into the grid and back mounts a new row at its first card: put the card in view back in place, or
  // the row rests between two cards, or on another card than its pip. Never on the first mount: the row
  // already starts at its first card.
  // The native row only reaches an offset its content is wide enough for. Right after a turn its cards
  // still have the old width, so a scroll then stops short at the old end (a phone turned on card 6
  // rested half a card off). The row is put back once its content has the new width.
  const contentWidth = useRef(0);
  const placeDue = useRef(false);
  const placeCard = useCallback(() => {
    const cards = features.length;
    const content = SPACING.xl * 2 + PEEK + cards * cardWidth + Math.max(0, cards - 1) * SPACING.sm;
    if (!placeDue.current || Math.abs(contentWidth.current - content) > 1) return;
    placeDue.current = false;
    scroller.current?.scrollTo({ x: indexRef.current * step, animated: false });
  }, [cardWidth, step, features.length]);
  const placed = useRef({ step, wide });
  useEffect(() => {
    if (placed.current.step === step && placed.current.wide === wide) return;
    placed.current = { step, wide };
    // The grid has no row: the next row is a new one, whose content is not laid out yet.
    if (wide) {
      contentWidth.current = 0;
      return;
    }
    placeDue.current = true;
    placeCard();
  }, [step, wide, placeCard]);
  const onContentSizeChange = (width: number) => {
    contentWidth.current = width;
    placeCard();
  };

  useEffect(() => {
    if (wide || !active || !appActive || touching || features.length < 2)
      return undefined;
    const timer = setInterval(
      () => jumpTo((indexRef.current + 1) % features.length),
      SHOWCASE_MS,
    );
    return () => clearInterval(timer);
  }, [wide, active, appActive, touching, features.length, jumpTo, holdSince]);

  if (features.length === 0) return null;

  const at = (x: number) => Math.min(last, Math.max(0, Math.round(x / step)));
  // The row loops: a swipe on past the last card comes back to the first, and back past the first
  // goes to the last (hand test 86: it stopped at card 12).
  const onDragEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    hold();
    const x = event.nativeEvent.contentOffset.x;
    const from = at(dragStartX.current);
    if (from === last && x > dragStartX.current) jumpTo(0);
    else if (from === 0 && x < dragStartX.current) jumpTo(last);
  };
  // The pip follows the scroll position and nothing else, so it always marks the card in view
  // (hand test 87: after a swipe that followed the timer it lagged one card).
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    movingUntil.current = Date.now() + 250;
    const i = at(event.nativeEvent.contentOffset.x);
    if (i !== index) setIndex(i);
  };
  const onSettle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = at(event.nativeEvent.contentOffset.x);
    indexRef.current = i;
    setIndex(i);
    setTouching(false);
  };
  // Each pip gets an equal share of the row, up to 44 pt, so the targets are as wide as the row allows.
  const pipWidth =
    rowWidth > 0 ? Math.min(44, rowWidth / features.length) : undefined;

  const renderCard = (feature: ShowcaseFeature, style: object) => (
    <AnimatedPressable
      key={feature.key}
      hapticType="selection"
      onPress={() => {
        if (Date.now() < movingUntil.current) return;
        feature.onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${feature.title} ${feature.line}${
        feature.mac ? ' On your computer.' : ''
      }${feature.pro ? ' Pro.' : ''}`}
      testID={`feature-showcase-${feature.key}`}
      style={style}
    >
      {/* Pro is a crown badge on the card's corner, half on and half off (the crown Home uses for
          Pro), not a line of its own: the tag ate a whole line (Mac, 2026-12-02). A computer card
          needs no badge: its own icon says computer. */}
      {feature.pro ? (
        <View
          style={styles.proBadge}
          testID={`feature-showcase-${feature.key}-pro`}
        >
          <IconMC name="crown" size={BADGE} color={colors.primary} />
        </View>
      ) : null}
      <View style={styles.cardTop}>
        <Icon
          name={feature.icon}
          size={ICON}
          color={colors.textSecondary}
          style={styles.icon}
        />
        <Text style={styles.title} numberOfLines={2}>
          {feature.title}
        </Text>
      </View>
      <View style={styles.lineRow}>
        {/* Wide cards are narrower than a phone's: the line gets a second line rather than an ellipsis. */}
        <Text style={styles.line} numberOfLines={wide ? 2 : 1}>
          {feature.line}
        </Text>
        <Icon name="arrow-right" size={16} color={colors.primary} />
      </View>
    </AnimatedPressable>
  );

  // As many columns as fit at GRID_CARD_MIN each, at least two; every card the same width, a short last row too.
  const gridColumns = Math.max(2, Math.floor((gridWidth + SPACING.sm) / (GRID_CARD_MIN + SPACING.sm)));
  const gridCardWidth = gridWidth > 0 ? (gridWidth - SPACING.sm * (gridColumns - 1)) / gridColumns : undefined;

  if (wide) {
    return (
      <View style={styles.showcase} testID="feature-showcase">
        <Text style={styles.kicker}>What you can do</Text>
        <View style={styles.grid} onLayout={event => setGridWidth(event.nativeEvent.layout.width)}>
          {features.map(feature => renderCard(feature, [styles.card, { width: gridCardWidth }]))}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.showcase} testID="feature-showcase">
      <Text style={styles.kicker}>What you can do</Text>
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        decelerationRate="fast"
        onScrollBeginDrag={event => {
          dragStartX.current = event.nativeEvent.contentOffset.x;
          setTouching(true);
        }}
        onScrollEndDrag={onDragEnd}
        onMomentumScrollEnd={onSettle}
        onScroll={onScroll}
        scrollEventThrottle={32}
        contentContainerStyle={styles.track}
        style={styles.scroller}
        onLayout={event => setFrameWidth(event.nativeEvent.layout.width)}
        onContentSizeChange={onContentSizeChange}
      >
        {features.map(feature => renderCard(feature, [styles.card, { width: cardWidth }]))}
      </ScrollView>
      {features.length > 1 ? (
        <View
          style={styles.pips}
          accessibilityRole="tablist"
          onLayout={event => setRowWidth(event.nativeEvent.layout.width)}
        >
          {features.map((item, i) => (
            <AnimatedPressable
              key={item.key}
              onPress={() => {
                hold();
                jumpTo(i);
              }}
              style={[styles.pipTarget, pipWidth ? { width: pipWidth } : null]}
              hitSlop={PIP_SLOP}
              accessibilityRole="tab"
              accessibilityLabel={item.title}
            >
              <View
                style={[styles.pip, i === index && styles.pipOn]}
                accessibilityState={{ selected: i === index }}
              />
            </AnimatedPressable>
          ))}
        </View>
      ) : null}
    </View>
  );
};

const ICON = 16;
const BADGE = 12;
const BADGE_BOX = 22;
/** How far the badge reaches past the card's top and right edges: under the 8 pt gap between cards. */
const BADGE_OUT = 7;
const TITLE_LINE = 18;

/** Grows the 20 pt pip row's targets to 44 pt. */
const PIP_SLOP = { top: SPACING.md, bottom: SPACING.md };

const createStyles = (colors: ThemeColors) => ({
  showcase: {
    gap: SPACING.sm,
    marginBottom: SPACING.lg,
  },
  kicker: {
    ...TYPOGRAPHY.label,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
  },
  // Full bleed to the screen edge so the next card peeks in; the track keeps the page gutter.
  scroller: { marginHorizontal: -SPACING.xl, marginTop: -BADGE_OUT },
  // The extra right padding lets the last card snap to the gutter like the others, so its index is exact.
  // The top padding keeps the Pro badge's upper half inside the scroller, which clips its content;
  // the scroller's negative margin gives that space back.
  // Wide: every card at once, two or more to a row as the column allows, each the same width.
  grid: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: SPACING.sm,
    paddingTop: BADGE_OUT,
  },
  track: {
    paddingTop: BADGE_OUT,
    paddingLeft: SPACING.xl,
    paddingRight: SPACING.xl + PEEK,
    gap: SPACING.sm,
  },
  card: {
    ...cardSurface(colors),
    // Tighter top and bottom than the sides: two short lines read lost in a tall card (Mac, 2026-12-02).
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    gap: SPACING.xs,
    // The row is as tall as its tallest card (a two-line title); the rest centre, not sit high.
    justifyContent: 'center' as const,
  },
  // The icon sits on the title's first line; the line below runs the card's full width.
  cardTop: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: SPACING.sm,
  },
  // Centred on the title's first line: the line is TITLE_LINE tall, the icon ICON.
  icon: { marginTop: (TITLE_LINE - ICON) / 2 },
  // Sits on the top-right corner itself, like a notification badge (Mac, 2026-12-02). It reaches
  // BADGE_OUT past the right edge: less than the gap between cards, so it never covers the next one.
  proBadge: {
    position: 'absolute' as const,
    top: -BADGE_OUT,
    right: -BADGE_OUT,
    width: BADGE_BOX,
    height: BADGE_BOX,
    borderRadius: BADGE_BOX / 2,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.primary,
  },
  // Card title and line use the doc's card roles (h3, bodySmall), not the screen title's.
  title: {
    ...TYPOGRAPHY.h3,
    lineHeight: TITLE_LINE,
    color: colors.text,
    flex: 1,
  },
  lineRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  line: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    flexShrink: 1,
  },
  // The row reaches as far as each pip's hitSlop (a touch outside its parent never lands), and the
  // negative margin gives the space back, so the row still looks 20 pt tall.
  pips: {
    flexDirection: 'row' as const,
    justifyContent: 'center' as const,
    paddingVertical: SPACING.md,
    marginVertical: -SPACING.md,
  },
  // A short row; hitSlop (in the markup) keeps each pip's target 44 pt tall.
  pipTarget: {
    height: 20,
    paddingHorizontal: SPACING.xs,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  pip: {
    width: 6,
    height: 6,
    borderRadius: RADIUS.full,
    // Darker than the dot field behind Home, so the row reads as pips (hand test 88).
    backgroundColor: colors.textMuted,
    opacity: 0.5,
  },
  pipOn: {
    opacity: 1,
    width: 18,
    backgroundColor: colors.primary,
  },
});
