import React from 'react';
import { msg } from '@offgrid/i18n';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { AnimatedEntry } from '../components/AnimatedEntry';
import { AppSwitch } from '../components/AppSwitch';
import { NumericStepper } from '../components/NumericStepper';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { useAppStore } from '../stores/appStore';
import { TEXT_SIZE, type ThemeColors } from '../theme';
import { SettingsAppearanceRow } from './SettingsAppearanceRow';
import type { createStyles } from './SettingsScreen.styles';

interface SettingsUiSectionProps {
  focusTrigger: number;
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
}

/** Settings > UI: appearance, text size, the dots and the animations, as on desktop. */
export const SettingsUiSection: React.FC<SettingsUiSectionProps> = ({ focusTrigger, styles, colors }) => {
  const themeMode = useAppStore(s => s.themeMode);
  const setThemeMode = useAppStore(s => s.setThemeMode);
  const textSize = useAppStore(s => s.textSize);
  const setTextSize = useAppStore(s => s.setTextSize);
  const backgroundDots = useAppStore(s => s.backgroundDots);
  const setBackgroundDots = useAppStore(s => s.setBackgroundDots);
  const setAnimations = useAppStore(s => s.setAnimations);
  const touchAnimations = useAppStore(s => s.touchAnimations);
  const setTouchAnimations = useAppStore(s => s.setTouchAnimations);
  // What the app does now: the person's choice, or the phone's while it follows the phone.
  const animations = !useReducedMotion();

  const row = (icon: string, label: string, desc: string, control: React.ReactNode, last = false) => (
    <View style={[styles.navItem, last && styles.navItemLast]}>
      <View style={styles.navItemIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon name={icon} size={16} color={colors.textSecondary} />
      </View>
      <View style={styles.navItemContent}>
        <Text style={styles.navItemTitle}>{label}</Text>
        <Text style={styles.navItemDesc}>{desc}</Text>
      </View>
      <View style={styles.navItemSwitch}>{control}</View>
    </View>
  );

  return (
    <View style={styles.navSection}>
      <SettingsAppearanceRow focusTrigger={focusTrigger} styles={styles} colors={colors} themeMode={themeMode} onSelect={setThemeMode} />
      <AnimatedEntry index={1} staggerMs={40} trigger={focusTrigger}>
        {row('type', msg('Size'), msg('Text across the app'), (
          <NumericStepper
            value={textSize}
            min={TEXT_SIZE.min}
            max={TEXT_SIZE.max}
            step={TEXT_SIZE.step}
            onChange={setTextSize}
            formatValue={percent => `${percent}%`}
            labels={{ decrease: msg('Smaller'), increase: msg('Larger'), reset: msg('Reset size') }}
            onReset={() => setTextSize(TEXT_SIZE.normal)}
            inRow
            testID="ui-text-size"
          />
        ))}
        {row('grid', msg('Dotted background'), msg('The dots behind every screen'), (
          <AppSwitch accessibilityLabel="Dotted background" value={backgroundDots} onValueChange={setBackgroundDots} testID="ui-background-dots" />
        ))}
        {row('wind', msg('Animations'), msg('Follows your phone until you pick'), (
          <AppSwitch accessibilityLabel="Animations" value={animations} onValueChange={setAnimations} testID="ui-animations" />
        ))}
        {row('target', msg('Touch animations'), msg('Buttons press in when you tap'), (
          <AppSwitch accessibilityLabel="Touch animations" value={animations && touchAnimations} onValueChange={setTouchAnimations} disabled={!animations} testID="ui-touch-animations" />
        ), true)}
      </AnimatedEntry>
    </View>
  );
};
