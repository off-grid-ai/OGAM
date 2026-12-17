/**
 * One feature on "What it does for you": where it runs and whether it is Pro, its picture, what it
 * does, what you get, and the one way in from here. Its own route, so Back returns to the guide
 * exactly where it was.
 */
import React, { useMemo } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { ScrollView } from '../../components/ScrollView';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/Feather';
import { guideWhereLabel } from '@offgrid/models';
import { AliveScreen } from '../../components/AliveScreen';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button } from '../../components/Button';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { FONTS, SPACING, TYPOGRAPHY, TRACKING } from '../../constants';
import { SCROLL_DEPTH_PROPS } from '../../constants/scrollDepth';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../navigation/types';
import { mobileGuideTopics } from './guideTopics';
import { GuidePicture } from './GuidePicture';
import { useGuideAction } from './useGuideAction';
import { useWideLayout } from '../../hooks/useWideLayout';
import { GuideTiles } from './GuideTiles';

/** How many of the rest of a topic's group a wide page shows beside it. */
const MORE_COUNT = 3;

export const GuideTopicScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { params } = useRoute<RouteProp<RootStackParamList, 'GuideTopic'>>();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const topics = useMemo(() => mobileGuideTopics(), []);
  const topic = useMemo(() => topics.find(t => t.id === params.id), [topics, params.id]);
  // The rest of its group, for the wide page's "More like this".
  const moreIds = useMemo(
    () => (topic ? topics.filter(t => t.group === topic.group && t.id !== topic.id).slice(0, MORE_COUNT).map(t => t.id) : []),
    [topics, topic],
  );
  const actionFor = useGuideAction();
  const action = topic ? actionFor(topic) : null;
  const { wide, width: windowWidth, portrait } = useWideLayout();
  // Wide: the picture takes the window's height below the header, so the page is full top to bottom.
  const { height: windowHeight } = useWindowDimensions();
  const pageHeight = Math.max(380, windowHeight - 140);
  // Held upright, the picture column is narrow: the picture keeps its own shape beside the words, and
  // More like this fills the width below, so the page is still full top to bottom.
  const stacked = wide && portrait;
  const pictureColumn = ((windowWidth - 2 * SPACING.xl - SPACING.xxl) * 3) / 5;
  const widePictureHeight =
    stacked && topic?.media
      ? Math.min(pageHeight, Math.round(pictureColumn / topic.media.aspect) + 16)
      : pageHeight;
  const moreBelowHeight = Math.max(240, pageHeight - widePictureHeight - SPACING.xl);

  const phonePictureHeight = topic?.media && topic.media.aspect > 1 ? 210 : 380;
  const pictureHeight = wide ? widePictureHeight : phonePictureHeight;
  const heading = topic ? (
    <>
      <Text style={styles.meta}>
        {guideWhereLabel('mobile', topic.where)} · {topic.pro ? 'Pro' : 'Free'}
      </Text>
      <Text style={styles.tagline}>{topic.tagline}</Text>
    </>
  ) : null;
  // Ask the guide about this feature in your own words, beside the way in.
  const actions = topic ? (
    <>
      <Button
        title="Ask more"
        variant="secondary"
        onPress={() => navigation.popTo('Guide', { ask: `Tell me more about ${topic.label}.`, at: Date.now() })}
        icon={<Icon name="message-circle" size={16} color={colors.textSecondary} />}
        style={styles.footerButton}
        testID="guide-topic-ask"
      />
      {action ? (
        <Button
          title={action.label}
          variant="hero"
          onPress={action.onPress}
          icon={<Icon name={action.icon} size={16} color={colors.onPrimary} />}
          style={styles.footerButton}
          testID="guide-topic-action"
        />
      ) : null}
    </>
  ) : null;

  return (
    <AliveScreen style={styles.container} edges={['top', 'bottom']} testID="guide-topic-screen">
      <ScreenHeader title={topic?.label ?? 'What it does for you'} onBack={() => navigation.goBack()} />
      {topic ? (
        <>
          <ScrollView {...SCROLL_DEPTH_PROPS} contentContainerStyle={styles.content}>
            {/* A wide window puts the picture beside the words, both filling the width; a phone stacks them. */}
            <View style={wide ? styles.wideRow : styles.stack}>
              {wide ? null : heading}
              <View style={wide ? styles.widePicture : undefined}>
                {topic.media ? (
                  <GuidePicture media={topic.media} label={topic.label} height={pictureHeight} />
                ) : (
                  <View style={[styles.iconHero, wide && { height: widePictureHeight }]} accessible={false}>
                    <Icon name={topic.icon} size={36} color={colors.primary} />
                  </View>
                )}
              </View>
              <View style={wide ? [styles.wideWords, { height: widePictureHeight }] : styles.stack}>
                {wide ? heading : null}
                <Text style={styles.description}>{topic.description}</Text>
                <View style={styles.highlights}>
                  {topic.highlights.map(line => (
                    <View key={line} style={styles.highlight}>
                      <Icon name="check" size={16} color={colors.primary} />
                      <Text style={styles.highlightText}>{line}</Text>
                    </View>
                  ))}
                </View>
                {wide ? <View style={styles.wideActions}>{actions}</View> : null}
                {wide && !stacked && moreIds.length > 0 ? (
                  <View style={styles.more}>
                    <Text style={styles.meta}>More like this</Text>
                    <GuideTiles ids={moreIds} only onPick={id => navigation.push('GuideTopic', { id })} />
                  </View>
                ) : null}
              </View>
            </View>
            {stacked && moreIds.length > 0 ? (
              <View style={[styles.more, { height: moreBelowHeight }]}>
                <Text style={styles.meta}>More like this</Text>
                <GuideTiles ids={moreIds} only onPick={id => navigation.push('GuideTopic', { id })} />
              </View>
            ) : null}
          </ScrollView>
          {wide ? null : <View style={styles.footer}>{actions}</View>}
        </>
      ) : (
        <View style={styles.content}>
          <Text style={styles.description}>This feature is not in this version of the app.</Text>
        </View>
      )}
    </AliveScreen>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.lg, paddingBottom: SPACING.xl, gap: SPACING.lg },
  meta: {
    ...TYPOGRAPHY.label,
    fontFamily: FONTS.mono,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.wider,
    color: colors.textMuted,
  },
  // The topic's promise, large and light: the one big line on the page.
  tagline: { ...TYPOGRAPHY.h1, fontWeight: '300' as const, color: colors.text, marginTop: -SPACING.sm },
  iconHero: {
    ...cardSurface(colors),
    height: 140,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  description: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  highlights: { gap: SPACING.sm },
  highlight: { flexDirection: 'row' as const, alignItems: 'flex-start' as const, gap: SPACING.sm },
  highlightText: { ...TYPOGRAPHY.body, color: colors.text, flex: 1 },
  footer: {
    flexDirection: 'row' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.sm,
  },
  footerButton: { flex: 1 },
  stack: { gap: SPACING.lg },
  wideRow: { flexDirection: 'row' as const, alignItems: 'flex-start' as const, gap: SPACING.xxl },
  widePicture: { flex: 3, minWidth: 0 },
  wideWords: { flex: 2, minWidth: 0, gap: SPACING.lg },
  // Fills the words column below the actions: the page has no blank lower half.
  more: { flex: 1, minHeight: 200, gap: SPACING.sm, marginTop: SPACING.md },
  wideActions: { flexDirection: 'row' as const, gap: SPACING.sm, marginTop: SPACING.sm },
});
