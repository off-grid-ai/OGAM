import { t } from '@offgrid/i18n';
import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { boostPromoLink } from '@offgrid/models';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY } from '../constants';
import { useAppStore } from '../stores/appStore';
import type { SmarterModel } from '../hooks/useSmarterModel';
import { boostPromo, stepUp, type StepUpAction, type StepUpMoment } from '../services/analytics/analytics';
import { OfflineError, openWebSheet } from '../services/proCheckout';
import { formatBytes } from '../utils/formatBytes';
import { AnimatedPressable } from './AnimatedPressable';
import { Button } from './Button';
import { chatCardStyles } from './chatCardStyles';

/** Why the card is here: a photo is about to go to a small model, the person asked, or they have had their first answer. */
export type SmarterReason = 'photo' | 'asked' | 'offer';

/** Which offer this is, for the opt-in stats. */
function momentOf(smarter: SmarterModel, reason: SmarterReason): StepUpMoment {
  if (reason !== 'offer') return reason;
  const { kind } = smarter.step;
  return kind === 'ready' || kind === 'coming' ? kind : 'first_answer';
}

interface Action { title: string; onPress: () => void; testID: string }

/** What each step says. A bigger download says how big; whether now is a good time is the person's call. */
function wording(smarter: SmarterModel, reason: SmarterReason): { icon: string; title: string; line: string } {
  const { current, step, tooSlow } = smarter;
  const photo = reason === 'photo';
  const small = current.level === 'quick'
    ? t('{0} is a very small model, so it often gets things wrong.', current.name)
    : t('{0} is good for everyday questions, but can get harder ones wrong.', current.name);
  const wrong = photo ? t('{0} often gets photos wrong.', current.name) : small;
  const icon = photo ? 'image' : 'trending-up';
  const title = photo ? t('Photos need a smarter model') : t('Get better answers');
  if (step.kind === 'ready') {
    return { icon: photo ? 'image' : 'check-circle', title: photo ? title : t('{0} is ready', step.name), line: photo ? `${wrong} ${t('{0} is already on this phone and reads them better.', step.name)}` : t('Switch to it for better answers.') };
  }
  if (step.kind === 'coming') {
    if (step.failed) return { icon: 'alert-circle', title: t('{0} stopped downloading', step.name), line: step.failed };
    return step.paused
      ? { icon: 'pause-circle', title: t('{0} is paused', step.name), line: t('Paused at {0}%. Resume it in Downloads.', step.percent) }
      : { icon: 'download', title: t('Downloading {0}', step.name), line: t('{0}% done. You can keep chatting.', step.percent) };
  }
  if (step.kind === 'elsewhere' || !step.goodAnswers) {
    const room = tooSlow
      ? t('Smarter models run slowly on this phone. You can run one on your computer and chat with it from here.')
      : t('Smarter models need more memory than this phone has. You can run one on your computer and chat with it from here.');
    return { icon, title, line: step.kind === 'get' ? `${wrong} ${room} ${t('Or get {0}, a small step up.', step.name)}` : `${wrong} ${room}` };
  }
  return { icon, title, line: `${wrong} ${t('{0} does much better. It’s a big download, {1}.', step.name, formatBytes(step.sizeBytes).replace(' ', '\u00a0'))}` };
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

  const moment = momentOf(smarter, reason);
  const { level } = smarter.current;
  useEffect(() => stepUp(moment, 'shown', level), [moment, level]);
  const chose = (action: StepUpAction, run: () => void) => () => { stepUp(moment, action, level); run(); };

  const get = chose('get', () => { setAnswer('yes'); smarter.get(); });
  const openBoost = () => {
    boostPromo('clicked', 'chat');
    openWebSheet(boostPromoLink('mobile', 'chat')).then(() => setOffline(false)).catch((e: unknown) => setOffline(e instanceof OfflineError));
  };
  const computer: Action = { title: t('Use my computer'), onPress: chose('computer', onUseComputer), testID: 'smarter-computer' };
  // The first is the one to take.
  const actions: Action[] = [];
  if (step.kind === 'ready') actions.push({ title: t('Switch to {0}', step.name), onPress: chose('switch', onSwitch), testID: 'smarter-switch' });
  if (step.kind === 'get' && step.goodAnswers) actions.push({ title: t('Download'), onPress: get, testID: 'smarter-get' }, computer);
  if (step.kind === 'get' && !step.goodAnswers) actions.push(computer, { title: t('Download ({0})', formatBytes(step.sizeBytes)), onPress: get, testID: 'smarter-get' });
  if (step.kind === 'coming' && step.failed) actions.push({ title: t('Try again'), onPress: chose('retry', smarter.retry), testID: 'smarter-retry' });
  if (step.kind === 'elsewhere') actions.push(computer, { title: t('See Boost'), onPress: chose('boost', openBoost), testID: 'smarter-boost' });

  return (
    <View style={styles.card} testID="smarter-model">
      <View style={styles.headerRow}>
        <Icon name={icon} size={16} color={colors.primary} style={styles.leadIcon} />
        <Text style={styles.title}>{title}</Text>
        <AnimatedPressable onPress={chose('close', onClose)} hitSlop={14} accessibilityRole="button" accessibilityLabel={t('Not now')} testID="smarter-close">
          <Icon name="x" size={16} color={colors.textSecondary} />
        </AnimatedPressable>
      </View>
      <Text style={styles.line} testID="smarter-line">{line}</Text>
      {offline && <Text style={styles.line} testID="smarter-offline">You're offline. Connect to the internet to see Boost.</Text>}
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map((action, index) => (
            <Button key={action.testID} title={action.title} size="small" variant={index === 0 ? 'hero' : 'outline'} style={styles.action}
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
});
