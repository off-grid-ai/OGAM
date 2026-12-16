import React from 'react';
import { Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { featureSwitchesFor, type SwitchableFeature } from '@offgrid/features';
import { AppSwitch } from '../components/AppSwitch';
import { AliveScreen } from '../components/AliveScreen';
import { ScreenHeader } from '../components/ScreenHeader';
import { ScrollView } from '../components/ScrollView';
import { useAppStore } from '../stores/appStore';
import { useTheme, useThemedStyles } from '../theme';
import { WideAside } from './GuideScreen/WideAside';
import { createStyles } from './SettingsScreen.styles';

const ICON: Record<SwitchableFeature, string> = {
  dictation: 'mic',
  voiceMode: 'headphones',
  scribe: 'edit-3',
  vault: 'lock',
  clipboard: 'clipboard',
  notes: 'file-text',
  meetings: 'users',
  day: 'sun',
  images: 'image',
  video: 'film',
  assistant: 'zap',
};
const PHONE_SWITCHES = featureSwitchesFor('mobile');

/** Settings › Features: one switch per feature this phone has. Off, it is gone from the app and from
 *  your paired devices. */
export const FeaturesSettingsScreen: React.FC = () => {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const switches = useAppStore(s => s.featureSwitches);
  const setFeatureSwitch = useAppStore(s => s.setFeatureSwitch);

  return (
    <AliveScreen style={styles.container}>
      <ScreenHeader title="Features" onBack={() => navigation.goBack()} backTestID="features-settings-back" />
      {/* Wide window: what the features give you, beside their switches. */}
      <WideAside pictureIds={['phone-notes', 'phone-vault']}>
        <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
          <Text style={styles.pageLead}>
            Switch off what you don't use. It leaves this phone and your paired devices.
          </Text>
          <View style={styles.navSection} testID="settings-feature-switches">
            {PHONE_SWITCHES.map((feature, index) => (
              <View
                key={feature.id}
                style={[styles.navItem, index === PHONE_SWITCHES.length - 1 && styles.navItemLast]}
              >
                {/* Decoration: hidden, or a screen reader reads its glyph. The switch carries the name. */}
                <View style={styles.navItemIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  <Icon name={ICON[feature.id]} size={16} color={colors.textSecondary} />
                </View>
                <View style={styles.navItemContent}>
                  <Text style={styles.navItemTitle} importantForAccessibility="no" accessibilityElementsHidden>
                    {t(feature.name)}
                  </Text>
                  <Text style={styles.navItemDesc} numberOfLines={2}>{t(feature.does)}</Text>
                </View>
                <AppSwitch
                  style={styles.navItemSwitch}
                  accessibilityLabel={t(feature.name)}
                  value={switches[feature.id]}
                  onValueChange={on => setFeatureSwitch(feature.id, on)}
                  testID={`feature-switch-${feature.id}`}
                />
              </View>
            ))}
          </View>
        </ScrollView>
      </WideAside>
    </AliveScreen>
  );
};
