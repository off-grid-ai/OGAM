import React, { useState } from 'react';
import {
  DEFAULT_FEATURE_SWITCHES,
  FEATURE_NAMES,
  type FeatureSwitches,
} from '@offgrid/features';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { AnimatedPressable } from '../../../components/AnimatedPressable';
import { useTheme, useThemedStyles } from '../../../theme';
import type { ThemeColors } from '../../../theme';
import { cardSurface } from '../../../theme/surface';
import { SPACING, TYPOGRAPHY } from '../../../constants';
import { useWideLayout } from '../../../hooks/useWideLayout';
import { boostPromoCopy } from '@offgrid/models';
import { t } from '@offgrid/i18n';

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


export interface FeatureUse {
  imagesMade: number;
  videosMade: number;
  hasVoice: boolean;
  hasSpeech: boolean;
  /** The private cloud offer still open (not closed on Models). */
  showBoost: boolean;
  /** This phone has the memory for a video model; when it doesn't, videos are made on your computer. */
  phoneMakesVideo?: boolean;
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
      line: use.phoneMakesVideo === false ? 'Short videos, made on your computer.' : 'Short videos, made on this phone.',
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
      line: 'With Off Grid AI on your computer: recorded and written up there.',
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

/** How many cards Home shows before "See all" (Hick: six choices, the rest one tap away). */
export const SHOWCASE_SHOWN = 6;
/** Rows of cards a wide window shows before "See all". */
const WIDE_ROWS = 4;
/** The narrowest a card gets: two to a row on a phone, more on a wide window. */
const GRID_CARD_MIN = 160;

/**
 * The top of Home: the first six things you can do as a grid of cards, the rest one tap away under
 * "See all", which opens them in place (no card is lost, nothing moves by itself). A Pro card says so
 * with a quiet PRO label inside its padding; the whole card is the target, so no arrows.
 */
export const FeatureShowcase: React.FC<{
  features: ShowcaseFeature[];
  /** Kept for Home's call site: the grid has no timer to pause while a sheet covers it. */
  active?: boolean;
  /** "See all" held by the screen, so it survives a switch between the phone and wide layouts, which
   *  mount the grid anew. Left out, the grid holds it itself. */
  showAll?: boolean;
  onShowAllChange?: (showAll: boolean) => void;
}> = ({ features, showAll: heldShowAll, onShowAllChange }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { wide } = useWideLayout();
  const [gridWidth, setGridWidth] = useState(0);
  const [ownShowAll, setOwnShowAll] = useState(false);
  const showAll = heldShowAll ?? ownShowAll;
  const setShowAll = (next: boolean) => (onShowAllChange ? onShowAllChange(next) : setOwnShowAll(next));
  if (features.length === 0) return null;

  // As many columns as fit at GRID_CARD_MIN each, at least two; on a phone always two.
  const fit = Math.floor((gridWidth + SPACING.sm) / (GRID_CARD_MIN + SPACING.sm));
  const columns = wide ? Math.max(2, Math.min(3, fit)) : 2;
  // A point to spare, in whole points: the reported width can be rounded up, and a fraction too many
  // drops the last card to its own row (Pixel Fold, 28 Dec 2026).
  const cardWidth = gridWidth > 0 ? Math.floor((gridWidth - 1 - SPACING.sm * (columns - 1)) / columns) : undefined;
  // A wide window has room beside its places: whole rows that fill it, not six cards over a blank half.
  const count = wide ? columns * WIDE_ROWS : SHOWCASE_SHOWN;
  const extra = features.length - count;
  const shown = showAll || extra <= 0 ? features : features.slice(0, count);

  return (
    <View style={styles.showcase} testID="feature-showcase">
      <View style={styles.head}>
        <Text style={styles.kicker}>What you can do</Text>
        {extra > 0 ? (
          <AnimatedPressable
            hapticType="selection"
            onPress={() => setShowAll(!showAll)}
            accessibilityRole="button"
            hitSlop={SEE_ALL_SLOP}
            testID="feature-showcase-see-all"
          >
            <Text style={styles.seeAll}>
              {showAll ? 'Show fewer' : t('See all {0}', features.length)}
            </Text>
          </AnimatedPressable>
        ) : null}
      </View>
      <View style={styles.grid} testID="showcase-grid" onLayout={event => setGridWidth(event.nativeEvent.layout.width)}>
        {shown.map(feature => (
          <AnimatedPressable
            key={feature.key}
            hapticType="selection"
            onPress={feature.onPress}
            accessibilityRole="button"
            accessibilityLabel={`${feature.title} ${feature.line}${
              feature.mac ? ' On your computer.' : ''
            }${feature.pro ? ' Pro.' : ''}`}
            testID={`feature-showcase-${feature.key}`}
            style={[styles.card, cardWidth ? { width: cardWidth } : styles.cardFallback]}
          >
            <View style={styles.cardTop}>
              <Icon
                name={feature.icon}
                size={ICON}
                color={colors.textSecondary}
              />
              {/* Four lines: the grid card is narrow, and a title cut mid-word says less than one that wraps. */}
              <Text style={styles.title} numberOfLines={4}>
                {feature.title}
              </Text>
              {/* Pro is said once, quietly, inside the card's padding (ui-balance: optical alignment). */}
              {feature.pro ? (
                <Text style={styles.pro} testID={`feature-showcase-${feature.key}-pro`}>
                  PRO
                </Text>
              ) : null}
            </View>
            {/* Room for the whole sentence on the narrowest card (an open foldable's half column). */}
            <Text style={styles.line} numberOfLines={3}>
              {feature.line}
            </Text>
          </AnimatedPressable>
        ))}
      </View>
    </View>
  );
};

const ICON = 16;
const TITLE_LINE = 20;
/** Grows the "See all" text to a 44 pt target. */
const SEE_ALL_SLOP = { top: SPACING.md, bottom: SPACING.md, left: SPACING.sm, right: SPACING.sm };

const createStyles = (colors: ThemeColors) => ({
  showcase: {
    gap: SPACING.sm,
    marginBottom: SPACING.lg,
  },
  head: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
  },
  kicker: {
    ...TYPOGRAPHY.label,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
  },
  seeAll: {
    ...TYPOGRAPHY.caption,
    color: colors.textSecondary,
  },
  grid: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: SPACING.sm,
  },
  card: {
    ...cardSurface(colors),
    padding: SPACING.md,
    gap: SPACING.xs,
  },
  cardFallback: { flexBasis: '48%' as const, flexGrow: 1 },
  // The icon centres on the whole title, however many lines it wraps to: pinned to the first line it
  // looked lopsided beside a three-line title (Mac, 2026-12-20). The line below runs the card's full width.
  cardTop: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
  },
  title: {
    ...TYPOGRAPHY.h3,
    lineHeight: TITLE_LINE,
    color: colors.text,
    flex: 1,
  },
  pro: {
    ...TYPOGRAPHY.label,
    lineHeight: TITLE_LINE,
    color: colors.textMuted,
  },
  line: {
    ...TYPOGRAPHY.caption,
    color: colors.textSecondary,
  },
});
