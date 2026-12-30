import React, { useEffect } from 'react';
import { Text, View } from 'react-native';
import { HELPER_WORDS, sizeExpectation, standingWords, type ModelStory } from '@offgrid/models';
import { useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { stepUp } from '../../services/analytics/analytics';
import { Button } from '../Button';

/**
 * What a model is like, before anyone downloads it: how good its answers are, whether this phone
 * runs a smarter one, what it is good for and what to check. The words are the shared ones. A model we have not tried gets facts and no promises.
 */
export const ModelStoryCard: React.FC<{
  story: ModelStory;
  readsPhotos: boolean;
  paramsBillion?: number;
  /** Who published it and how many people use it: small, under the words. */
  source?: string;
  /** This phone's best model is smarter than this one: say so, one tap from it. */
  smarter?: { name: string; goodAnswers?: boolean; onOpen: () => void };
  /** This is that best model. */
  bestHere?: boolean;
  /** False for one whose answers don't hold together: then it says why the phone has nothing better. */
  goodAnswers?: boolean;
}> = ({ story, readsPhotos, paramsBillion, source, smarter, bestHere, goodAnswers }) => {
  const styles = useThemedStyles(createStyles);
  const words = story.kind === 'unknown' ? undefined : HELPER_WORDS[story.level];
  // The offer shows only on a page whose model we know.
  const offerFrom = story.kind === 'known' && smarter ? story.level : undefined;
  useEffect(() => {
    if (offerFrom) stepUp('model_page', 'shown', offerFrom);
  }, [offerFrom]);
  return (
    <View style={styles.card} testID="model-story">
      {story.kind === 'known' && words && <>
        <Text style={styles.title} accessibilityRole="header">{words.name}</Text>
        <Text style={styles.text}>{words.expect}</Text>
        {smarter && (
          <View style={styles.smarter} testID="model-smarter">
            <Text style={[styles.text, styles.lead]}>{standingWords('smarter-one-runs', 'phone', smarter.goodAnswers)}</Text>
            <Button title={`See ${smarter.name}`} size="small" variant="outline" onPress={() => { stepUp('model_page', 'open', story.level); smarter.onOpen(); }} testID="model-smarter-open" />
          </View>
        )}
        {bestHere && <Text style={[styles.text, styles.lead]} testID="model-best-here">{standingWords('best-here', 'phone', goodAnswers)}</Text>}
        <Text style={styles.text}><Text style={styles.lead}>Good for: </Text>{(readsPhotos ? words.goodForWithPhotos : words.goodFor).toLowerCase()}</Text>
        <Text style={styles.text}><Text style={styles.lead}>Double-check: </Text>{words.checkOn.toLowerCase()}</Text>
      </>}
      {story.kind === 'changed' && words && <>
        <Text style={styles.title} accessibilityRole="header">{`Based on ${story.original}`}</Text>
        <Text style={styles.text}>Someone changed it, so it may answer differently from the original.</Text>
        <Text style={styles.text}><Text style={styles.lead}>The original: </Text>{words.name.toLowerCase()}. {words.expect}</Text>
      </>}
      {story.kind === 'unknown' && <>
        <Text style={styles.title} accessibilityRole="header">We haven’t tried this one</Text>
        <Text style={styles.text}>{[sizeExpectation(paramsBillion), readsPhotos ? 'It can read photos.' : undefined].filter(Boolean).join(' ')
          || 'Try it with something small first.'}</Text>
      </>}
      {!!source && <Text style={styles.source}>{source}</Text>}
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  card: { ...cardSurface(colors), marginHorizontal: SPACING.xl, marginTop: SPACING.md, marginBottom: SPACING.xl, padding: SPACING.lg, gap: SPACING.sm },
  title: { ...TYPOGRAPHY.h2, color: colors.text },
  text: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  lead: { color: colors.text },
  smarter: { gap: SPACING.md, marginBottom: SPACING.xs },
  source: { ...TYPOGRAPHY.meta, color: colors.textMuted },
});
