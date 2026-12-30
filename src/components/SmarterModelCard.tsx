import { t } from '@offgrid/i18n';
import React, { useState } from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { boostPromoLink } from '@offgrid/models';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING } from '../constants';
import { useAppStore } from '../stores/appStore';
import type { SmarterModel } from '../hooks/useSmarterModel';
import { boostPromo } from '../services/analytics/analytics';
import { OfflineError, openWebSheet } from '../services/proCheckout';
import { formatBytes } from '../utils/formatBytes';
import { AnimatedPressable } from './AnimatedPressable';
import { Button } from './Button';
import { chatCardStyles } from './chatCardStyles';

/** Why the card is here: a photo is about to go to a small model, the person asked, or they have had their first answer. */
export type SmarterReason = 'photo' | 'asked' | 'offer';

interface Action { title: string; onPress: () => void; testID: string }

/** What each step says and offers. */
function wording(smarter: SmarterModel, reason: SmarterReason): { icon: string; title: string; line: string } {
  const { current, step } = smarter;
  const photo = reason === 'photo';
  if (step.kind === 'ready') {
    return photo
      ? { icon: 'image', title: t('Use your smarter model for photos'), line: t('{0} can get photos wrong. {1} reads them better, and it’s on this phone.', current.name, step.name) }
      : { icon: 'check-circle', title: t('Your smarter model is ready'), line: t('{0} gives fuller answers and reads photos better.', step.name) };
  }
  if (step.kind === 'coming') {
    const title = t('{0} is on its way', step.name);
    if (step.failed) return { icon: 'alert-circle', title: t('{0} stopped downloading', step.name), line: step.failed };
    if (step.paused) return { icon: 'pause-circle', title, line: t('Paused at {0}%. Resume it in Downloads.', step.percent) };
    return step.wifiOnly && step.percent === 0
      ? { icon: 'wifi', title, line: t('It downloads on Wi-Fi. Keep chatting, we’ll tell you when it’s ready.') }
      : { icon: 'download', title, line: t('{0}% downloaded. Keep chatting, we’ll tell you when it’s ready.', step.percent) };
  }
  if (step.kind === 'elsewhere') {
    return photo
      ? { icon: 'image', title: t('Photos need a smarter model'), line: t('{0} can get photos wrong, and it’s the best this phone runs. Your computer or Boost can do better.', current.name) }
      : { icon: 'trending-up', title: t('Want smarter answers?'), line: t('{0} is the best this phone runs. Your computer or Boost can do better.', current.name) };
  }
  return photo
    ? { icon: 'image', title: t('Photos need a smarter model'), line: t('{0} can get photos wrong. {1} reads them better.', current.name, step.name) }
    : { icon: 'trending-up', title: t('Want smarter answers?'), line: current.level === 'quick'
      ? t('You’re on your quick starter. {0} gives fuller answers and reads photos better.', step.name)
      : t('{0} gives fuller answers and reads photos better.', step.name) };
}

/**
 * Moves a person from the small model that gave them a fast first answer to a smarter one. It never blocks: they can
 * keep chatting, or send the photo anyway.
 */
export const SmarterModelCard: React.FC<{
  smarter: SmarterModel;
  reason: SmarterReason;
  onSwitch: () => void;
  onClose: () => void;
  onUseComputer: () => void;
}> = ({ smarter, reason, onSwitch, onClose, onUseComputer }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const setAnswer = useAppStore(s => s.setSmarterModelAnswer);
  const [offline, setOffline] = useState(false);
  const { step } = smarter;
  const { icon, title, line } = wording(smarter, reason);

  const get = (anyNetwork?: boolean) => () => { setAnswer('yes'); smarter.get(anyNetwork); };
  const openBoost = () => {
    boostPromo('clicked', 'chat');
    openWebSheet(boostPromoLink('mobile', 'chat')).then(() => setOffline(false)).catch((e: unknown) => setOffline(e instanceof OfflineError));
  };
  const actions: Action[] = [];
  if (step.kind === 'ready') actions.push({ title: t('Switch'), onPress: onSwitch, testID: 'smarter-switch' });
  if (step.kind === 'get') actions.push({ title: t('Get it on Wi-Fi ({0})', formatBytes(step.sizeBytes)), onPress: get(), testID: 'smarter-get' });
  if (step.kind === 'coming' && step.failed) actions.push({ title: t('Try again'), onPress: smarter.retry, testID: 'smarter-retry' });
  if (step.kind === 'coming' && !step.failed && step.wifiOnly && step.percent === 0) {
    actions.push({ title: t('Download now'), onPress: get(true), testID: 'smarter-any-network' });
  }
  if (step.kind === 'elsewhere') {
    actions.push({ title: t('Use my computer'), onPress: onUseComputer, testID: 'smarter-computer' }, { title: t('See Boost'), onPress: openBoost, testID: 'smarter-boost' });
  }
  const primary = step.kind === 'ready' || step.kind === 'get';

  return (
    <View style={styles.card} testID="smarter-model">
      <View style={styles.headerRow}>
        <Icon name={icon} size={14} color={colors.primary} style={styles.leadIcon} />
        <Text style={styles.title}>{title}</Text>
        <AnimatedPressable onPress={onClose} hitSlop={14} accessibilityRole="button" accessibilityLabel={t('Not now')} testID="smarter-close">
          <Icon name="x" size={16} color={colors.textSecondary} />
        </AnimatedPressable>
      </View>
      <Text style={styles.line} testID="smarter-line">{line}</Text>
      {offline && <Text style={styles.line} testID="smarter-offline">You're offline. Connect to the internet to see Boost.</Text>}
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map((action, index) => (
            <Button key={action.testID} title={action.title} size="small" variant={index === 0 && primary ? 'hero' : 'outline'}
              onPress={action.onPress} testID={action.testID} />
          ))}
        </View>
      )}
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  ...chatCardStyles(colors),
  line: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  actions: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: SPACING.sm, marginTop: SPACING.md },
});
