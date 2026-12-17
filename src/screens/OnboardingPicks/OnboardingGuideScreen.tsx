/**
 * Onboarding step 3: how it works, for what you picked. Each pick is a card that opens its guide
 * page (its own route, so Back returns here); then model setup, with your picks checked. On a wide
 * window (tablet, iPad, DeX) each pick is a tile with a real screen of it, and the tiles fill the window.
 */
import React, { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';
import { ScrollView } from '../../components/ScrollView';
import Icon from 'react-native-vector-icons/Feather';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { DEFAULT_PICKS } from '@offgrid/features';
import { AliveScreen } from '../../components/AliveScreen';
import { Button } from '../../components/Button';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Pressable } from '../../components/Touchable';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { useAppStore } from '../../stores/appStore';
import { flowResumed } from '../../services/analytics/analytics';
import type { RootStackParamList } from '../../navigation/types';
import { pickedTopics } from '../../services/onboardingPicks';
import { mobileGuideTopics } from '../GuideScreen/guideTopics';
import { createPicksStyles } from './styles';
import { finishPicks } from './finish';
import { useWideLayout } from '../../hooks/useWideLayout';
import { GuideTiles } from '../GuideScreen/GuideTiles';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'OnboardingGuide'>;
};

export const OnboardingGuideScreen: React.FC<Props> = ({ navigation }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createPicksStyles);
  const own = useThemedStyles(createStyles);
  const picks = useAppStore(s => s.onboardingPicks) ?? DEFAULT_PICKS;
  const { wide } = useWideLayout();
  useEffect(() => {
    flowResumed('onboarding', 'guide_shown');
  }, []);
  const topics = useMemo(() => {
    const all = mobileGuideTopics();
    return pickedTopics(picks)
      .map(id => all.find(t => t.id === id))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
  }, [picks]);
  return (
    <AliveScreen
      style={styles.container}
      edges={['top', 'bottom']}
      testID="onboarding-guide"
    >
      <ScreenHeader title="How it works" onBack={() => navigation.goBack()} />
      {wide ? (
        <View style={[styles.content, own.wideBody]}>
          <Text style={styles.title}>Your picks</Text>
          <Text style={styles.description}>
            Tap one to see how it works. Next we set up its models.
          </Text>
          <GuideTiles
            ids={topics.map(t => t.id)}
            only
            onPick={id => navigation.push('GuideTopic', { id })}
            testIDPrefix="onboarding-topic"
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>Your picks</Text>
          <Text style={styles.description}>
            Tap one to see how it works. Next we set up its models.
          </Text>
          {topics.map(topic => (
            <Pressable
              key={topic.id}
              onPress={() => navigation.push('GuideTopic', { id: topic.id })}
              accessibilityRole="button"
              accessibilityLabel={topic.label}
              testID={`onboarding-topic-${topic.id}`}
              style={({ pressed }: { pressed: boolean }) => [
                own.card,
                pressed && own.pressed,
              ]}
            >
              <Icon name={topic.icon} size={20} color={colors.primary} />
              <View style={own.text}>
                <Text style={own.label}>
                  {topic.label}
                  {topic.pro ? '  ·  Pro' : ''}
                </Text>
                <Text style={own.tagline}>{topic.tagline}</Text>
              </View>
              <Icon name="chevron-right" size={18} color={colors.textMuted} />
            </Pressable>
          ))}
        </ScrollView>
      )}
      <View style={wide ? [styles.footer, styles.footerWide] : styles.footer}>
        <Button
          title="Set up my models"
          // The screen's one main action: the emerald wash (hero), not the quiet slab.
          variant="hero"
          onPress={() => finishPicks(navigation, picks)}
          style={wide ? styles.footerMainWide : styles.footerMain}
          testID="onboarding-finish"
        />
      </View>
    </AliveScreen>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  card: {
    ...cardSurface(colors),
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    padding: SPACING.lg,
  },
  wideBody: { flex: 1 },
  pressed: { transform: [{ scale: 0.98 }] },
  text: { flex: 1, gap: SPACING.xxs },
  label: { ...TYPOGRAPHY.body, color: colors.text },
  tagline: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
});
