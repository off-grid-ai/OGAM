import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { AnimatedPressable } from './AnimatedPressable';
import { useAppStore } from '../stores';
import { hasOwnImageParameters } from '../services/imageParameterPolicy';
import { DEFAULT_IMAGE_STEPS, OLD_DEFAULT_IMAGE_STEPS } from '../utils/imageGenAdvice';

/**
 * Recommends 28 steps, once, to someone whose saved 50 was the old default (appStoreMigrations): the first time they open
 * the media sheet on a picture. Their 50 stays until they tap. A model that keeps its own steps would not change, so it waits for one that would.
 */
export const PictureStepsCard: React.FC = () => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { pictureStepsNoteDue, setPictureStepsNoteShown, downloadedImageModels, activeImageModelId, settings, updateSettings } = useAppStore();
  const model = downloadedImageModels.find(m => m.id === activeImageModelId);
  const due = pictureStepsNoteDue && settings.imageSteps === OLD_DEFAULT_IMAGE_STEPS && !!model && !hasOwnImageParameters(model);
  const [showing, setShowing] = useState(false);

  useEffect(() => {
    if (!due) return;
    setShowing(true);
    setPictureStepsNoteShown();
  }, [due, setPictureStepsNoteShown]);

  if (!showing) return null;
  return (
    <View style={styles.card} testID="picture-steps-note">
      <View style={styles.row}>
        <Icon name="zap" size={14} color={colors.primary} style={styles.leadIcon} />
        <Text style={styles.text}>
          We recommend 28 picture steps instead of your 50. Pictures come out about 40% faster and look just as good.
        </Text>
        <AnimatedPressable onPress={() => setShowing(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Dismiss" testID="picture-steps-note-dismiss">
          <Icon name="x" size={16} color={colors.textSecondary} />
        </AnimatedPressable>
      </View>
      <AnimatedPressable
        onPress={() => {
          setShowing(false);
          updateSettings({ imageSteps: DEFAULT_IMAGE_STEPS });
        }}
        accessibilityRole="button"
        style={styles.action}
        testID="picture-steps-note-use"
      >
        <Text style={styles.actionText}>Use 28 steps</Text>
      </AnimatedPressable>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  card: {
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceLight,
    paddingTop: SPACING.sm,
    paddingHorizontal: SPACING.md,
    marginHorizontal: SPACING.xl,
  },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: SPACING.sm,
  },
  leadIcon: { marginTop: SPACING.xxs },
  text: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.text,
    flex: 1,
  },
  action: {
    minHeight: 44,
    justifyContent: 'center' as const,
    alignSelf: 'flex-start' as const,
    marginLeft: SPACING.xl,
  },
  actionText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.primary,
  },
});
