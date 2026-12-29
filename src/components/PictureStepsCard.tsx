import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { AnimatedPressable } from './AnimatedPressable';
import { useAppStore } from '../stores';
import { hasOwnImageParameters } from '../services/imageParameterPolicy';

/**
 * Said once, to someone whose saved 50 picture steps an update moved to 28 (appStoreMigrations): the first time they
 * make a picture after it, with the way back. A model that keeps its own steps did not change, so it waits for one that did.
 */
export const PictureStepsCard: React.FC<{ makingPictures: boolean; onChange: () => void }> = ({ makingPictures, onChange }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { pictureStepsNoteDue, setPictureStepsNoteShown, downloadedImageModels, activeImageModelId } = useAppStore();
  const model = downloadedImageModels.find(m => m.id === activeImageModelId);
  const due = pictureStepsNoteDue && makingPictures && !!model && !hasOwnImageParameters(model);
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
          Pictures now take 28 steps instead of 50. They come out about 40% faster and look just as good. You can change it back in picture settings.
        </Text>
        <AnimatedPressable onPress={() => setShowing(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Dismiss" testID="picture-steps-note-dismiss">
          <Icon name="x" size={16} color={colors.textSecondary} />
        </AnimatedPressable>
      </View>
      <AnimatedPressable
        onPress={() => {
          setShowing(false);
          onChange();
        }}
        accessibilityRole="button"
        style={styles.action}
        testID="picture-steps-note-change"
      >
        <Text style={styles.actionText}>Change it</Text>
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
    marginHorizontal: SPACING.lg,
    marginBottom: SPACING.sm,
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
