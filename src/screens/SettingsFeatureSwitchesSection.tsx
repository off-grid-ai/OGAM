import React from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { featureSwitchesFor, type SwitchableFeature } from '@offgrid/features';
import { AppSwitch } from '../components/AppSwitch';
import { AnimatedEntry } from '../components/AnimatedEntry';
import { SectionLabel } from '../components/SectionLabel';
import { useAppStore } from '../stores/appStore';
import type { ThemeColors } from '../theme';
import type { createStyles } from './SettingsScreen.styles';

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

interface SettingsFeatureSwitchesSectionProps {
  focusTrigger: number;
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
}

/** Settings → Features: one switch per feature this phone has. Off, it is gone from the app and from
 *  your paired devices. */
export const SettingsFeatureSwitchesSection: React.FC<SettingsFeatureSwitchesSectionProps> = ({
  focusTrigger,
  styles,
  colors,
}) => {
  const switches = useAppStore(s => s.featureSwitches);
  const setFeatureSwitch = useAppStore(s => s.setFeatureSwitch);

  return (
    <AnimatedEntry index={9} staggerMs={40} trigger={focusTrigger}>
      <SectionLabel title="Features" />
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
    </AnimatedEntry>
  );
};
