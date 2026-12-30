import React, { useEffect } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { biggerElsewhere, goodForLine, HELPER_WORDS, popularityLine, sizeExpectation, standingWords, type ModelStory } from '@offgrid/models';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { RADIUS, SPACING, TYPOGRAPHY } from '../../constants';
import { stepUp } from '../../services/analytics/analytics';

/**
 * What a model is like, before anyone downloads it: what it is good for, where it falls short, and
 * whether this phone runs a smarter one. The words are the shared ones. A model no benchmark covers shows how much it is used.
 */
export const ModelStoryCard: React.FC<{
  story: ModelStory;
  readsPhotos: boolean;
  paramsBillion?: number;
  /** From Hugging Face: what we can say about one no benchmark covers. */
  downloads?: number;
  likes?: number;
  /** This phone's best model is smarter than this one: say so, one tap from it. */
  smarter?: { name: string; goodAnswers?: boolean; onOpen: () => void };
  /** This is that best model. */
  bestHere?: boolean;
  /** False for one whose answers don't hold together: then it says why the phone has nothing better. */
  goodAnswers?: boolean;
}> = ({ story, readsPhotos, paramsBillion, downloads, likes, smarter, bestHere, goodAnswers }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const words = story.kind === 'unknown' ? undefined : HELPER_WORDS[story.level];
  const unknown = [popularityLine(downloads, likes), sizeExpectation(paramsBillion), readsPhotos ? 'It can see photos.' : undefined].filter(Boolean);
  if (unknown.length === 0) unknown.push('New on Hugging Face');
  // The offer shows only on a page whose model we know.
  const offerFrom = story.kind === 'known' && smarter ? story.level : undefined;
  useEffect(() => {
    if (offerFrom) stepUp('model_page', 'shown', offerFrom);
  }, [offerFrom]);
  return (
    <View style={styles.card} testID="model-story">
      {story.kind === 'known' && words && <>
        <Text style={styles.title} accessibilityRole="header">{goodForLine(words, readsPhotos)}</Text>
        <Text style={styles.text}>{words.limit}</Text>
        {smarter && (
          <TouchableOpacity style={styles.smarter} accessibilityRole="button" testID="model-smarter-open"
            accessibilityLabel={`${standingWords('smarter-one-runs', 'phone', smarter.goodAnswers)}: ${smarter.name}`}
            onPress={() => { stepUp('model_page', 'open', story.level); smarter.onOpen(); }}>
            <View style={styles.smarterWords}>
              <Text style={styles.smarterTitle}>{standingWords('smarter-one-runs', 'phone', smarter.goodAnswers)}</Text>
              <Text style={styles.text}>{smarter.name}</Text>
            </View>
            <Icon name="chevron-right" size={20} color={colors.primary} />
          </TouchableOpacity>
        )}
        {smarter?.goodAnswers === false && <Text style={styles.text}>{biggerElsewhere('phone')}</Text>}
        {bestHere && <Text style={[styles.text, styles.lead]} testID="model-best-here">{standingWords('best-here', 'phone', goodAnswers)}</Text>}
      </>}
      {story.kind === 'changed' && words && <>
        <Text style={styles.title} accessibilityRole="header">{`Based on ${story.original}`}</Text>
        <Text style={styles.text}>Someone changed it, so its answers may differ.</Text>
        <Text style={styles.text}><Text style={styles.lead}>The original: </Text>{goodForLine(words, readsPhotos).toLowerCase()}.</Text>
      </>}
      {story.kind === 'unknown' && <>
        <Text style={styles.title} accessibilityRole="header">{unknown[0]}</Text>
        {unknown.length > 1 && <Text style={styles.text}>{unknown.slice(1).join(' ')}</Text>}
      </>}
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  card: { ...cardSurface(colors), marginHorizontal: SPACING.xl, marginTop: SPACING.md, marginBottom: SPACING.xl, padding: SPACING.lg, gap: SPACING.sm },
  title: { ...TYPOGRAPHY.h2, color: colors.text },
  text: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  lead: { color: colors.text },
  smarter: {
    flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.md, minHeight: 56, marginTop: SPACING.xs,
    paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, borderRadius: RADIUS.sm, borderWidth: 1, borderColor: colors.primary,
  },
  smarterWords: { flex: 1, gap: SPACING.xs },
  smarterTitle: { ...TYPOGRAPHY.body, color: colors.primary },
});
