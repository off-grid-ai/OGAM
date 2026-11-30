import React from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { FEATURE_SWITCHES, type SwitchableFeature } from '@offgrid/features';
import { AppSwitch } from '../components/AppSwitch';
import { AnimatedEntry } from '../components/AnimatedEntry';
import { SectionLabel } from '../components/SectionLabel';
import { useAppStore } from '../stores/appStore';
import type { ThemeColors } from '../theme';
import type { createStyles } from './SettingsScreen.styles';

const ICON: Record<SwitchableFeature, string> = { vault: 'lock', scribe: 'edit-3' };

interface SettingsFeatureSwitchesSectionProps {
  focusTrigger: number;
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
}

/** Settings → Features: one switch per feature a person can turn off. Off, it is gone from the app. */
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
        {FEATURE_SWITCHES.map((feature, index) => (
          <View
            key={feature.id}
            style={[styles.navItem, index === FEATURE_SWITCHES.length - 1 && styles.navItemLast]}
          >
            {/* Decoration: hidden, or a screen reader reads its glyph. The switch carries the name. */}
            <View style={styles.navItemIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Icon name={ICON[feature.id]} size={16} color={colors.textSecondary} />
            </View>
            <View style={styles.navItemContent}>
              <Text style={styles.navItemTitle} importantForAccessibility="no" accessibilityElementsHidden>
                {t(feature.name)}
              </Text>
              <Text style={styles.navItemDesc} numberOfLines={1}>{t(feature.does)}</Text>
            </View>
            <AppSwitch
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
