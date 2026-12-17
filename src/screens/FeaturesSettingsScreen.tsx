/**
 * Settings › Features: every feature this phone has, once. Its star puts it first on Home and in
 * model setup; its switch takes it off this phone and your paired devices.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { useNavigation, type NavigationProp } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { featureRows, tierOf, togglePartAnywhere, type FeatureRow } from '@offgrid/features';
import { AppSwitch } from '../components/AppSwitch';
import { AliveScreen } from '../components/AliveScreen';
import { Button } from '../components/Button';
import { ScreenHeader } from '../components/ScreenHeader';
import { Pressable } from '../components/Touchable';
import { SPACING } from '../constants';
import { useWideLayout } from '../hooks/useWideLayout';
import type { RootStackParamList } from '../navigation/types';
import { PICKS_PLATFORM, pickedTopics } from '../services/onboardingPicks';
import { useAppStore } from '../stores/appStore';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { PART_ICONS } from './OnboardingPicks/PickRow';
import { PicksBody } from './OnboardingPicks/PicksBody';
import { createPicksStyles } from './OnboardingPicks/styles';
import { createStyles as createSettingsStyles } from './SettingsScreen.styles';

const NONE = { groups: [], parts: [] };
const GROUPS = featureRows(PICKS_PLATFORM);

const Feature: React.FC<{ row: FeatureRow; last: boolean }> = ({ row, last }) => {
  const { colors } = useTheme();
  const settings = useThemedStyles(createSettingsStyles);
  const styles = useThemedStyles(createStyles);
  const { switchId, part } = row;
  const on = useAppStore(s => !switchId || s.featureSwitches[switchId]);
  const starred = useAppStore(s => !!part && !!s.onboardingPicks?.parts.includes(part.id));
  const setFeatureSwitch = useAppStore(s => s.setFeatureSwitch);
  const star = () => {
    const { onboardingPicks, setOnboardingPicks } = useAppStore.getState();
    const next = togglePartAnywhere(onboardingPicks ?? NONE, row.id, PICKS_PLATFORM);
    // The last one out leaves no picks: Home looks as it always did.
    setOnboardingPicks(next.parts.length ? next : null);
  };
  return (
    <View style={[settings.navItem, styles.row, last && settings.navItemLast]}>
      {part ? (
        <Pressable
          onPress={star}
          disabled={!on}
          hitSlop={SPACING.sm}
          style={({ pressed }: { pressed: boolean }) => [styles.star, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ selected: starred, disabled: !on }}
          accessibilityLabel={`${t(row.name)}: ${starred ? t('Shown first on Home') : t('Show first on Home')}`}
          testID={`feature-star-${row.id}`}
        >
          <Icon name="star" size={18} color={starred && on ? colors.primary : colors.textMuted} />
        </Pressable>
      ) : (
        <View style={styles.star} />
      )}
      {/* Decoration: hidden, or a screen reader reads its glyph. */}
      <View style={styles.icon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon name={PART_ICONS[row.id] ?? 'circle'} size={16} color={on ? colors.text : colors.textMuted} />
      </View>
      <View style={settings.navItemContent}>
        <View style={styles.titleLine}>
          <Text style={[settings.navItemTitle, !on && styles.off]}>{t(row.name)}</Text>
          {part && tierOf(part, PICKS_PLATFORM) === 'pro' ? <Text style={styles.pro}>{t('Pro')}</Text> : null}
        </View>
        <Text style={settings.navItemDesc}>{t(row.does)}</Text>
      </View>
      {switchId && !row.follows ? (
        <AppSwitch
          style={settings.navItemSwitch}
          accessibilityLabel={t(row.name)}
          value={on}
          onValueChange={next => setFeatureSwitch(switchId, next)}
          testID={`feature-switch-${switchId}`}
        />
      ) : null}
    </View>
  );
};

export const FeaturesSettingsScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const picksStyles = useThemedStyles(createPicksStyles);
  const settings = useThemedStyles(createSettingsStyles);
  const { wide } = useWideLayout();
  const picks = useAppStore(s => s.onboardingPicks) ?? NONE;
  return (
    <AliveScreen style={picksStyles.container} edges={['top', 'bottom']} testID="settings-feature-switches">
      <ScreenHeader title="Features" onBack={() => navigation.goBack()} backTestID="features-settings-back" />
      <PicksBody contentStyle={picksStyles.content} pictureIds={pickedTopics(picks)}>
        <Text style={picksStyles.description}>
          {t('Star what you use most: it leads Home and model setup.')}{' '}
          {t("Switch off what you don't use: it leaves this phone and your paired devices.")}
        </Text>
        {GROUPS.map(({ group, rows }) => (
          <View key={group.id} style={picksStyles.group}>
            <Text style={picksStyles.section}>{t(group.name)}</Text>
            <View style={settings.navSection}>
              {rows.map((row, index) => (
                <Feature key={row.id} row={row} last={index === rows.length - 1} />
              ))}
            </View>
          </View>
        ))}
      </PicksBody>
      <View style={wide ? [picksStyles.footer, picksStyles.footerWide] : picksStyles.footer}>
        <Button
          title="Set up their models"
          variant="outline"
          onPress={() => navigation.navigate('AutoSetup')}
          style={wide ? picksStyles.footerMainWide : picksStyles.footerMain}
          testID="features-setup-models"
        />
      </View>
    </AliveScreen>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  row: { alignItems: 'flex-start' as const, gap: SPACING.sm },
  // The star's column is there without a star too, so every name starts on one edge.
  star: { width: 24, height: 24, alignItems: 'center' as const, justifyContent: 'center' as const },
  pressed: { opacity: 0.5 },
  icon: { width: 20, height: 24, alignItems: 'center' as const, justifyContent: 'center' as const },
  titleLine: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.sm },
  off: { color: colors.textMuted },
  pro: createPicksStyles(colors, _shadows).eyebrow,
});
