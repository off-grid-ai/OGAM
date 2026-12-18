import React from 'react';
import { StyleSheet, View, Text } from 'react-native';
import { LoadingDots } from '../LoadingDots';
import Icon from 'react-native-vector-icons/Feather';
import { AnimatedPressable } from '../../components/AnimatedPressable';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { cardFill } from '../../theme/surface';
import { TYPOGRAPHY, SPACING, RADIUS } from '../../constants';
import type { ModelRowLabels, ModelRowType } from './ModelsManagerSheet';

type Props = {
  labels: ModelRowLabels;
  isLoading: boolean;
  onPress: () => void;
  onPressType?: (type: ModelRowType) => void;
};

/** The selector is 34 px tall to sit like desktop's chip; the slop makes it a 44 px touch target. */
const CHIP_SLOP = { top: 5, bottom: 5, left: 2, right: 2 };

/**
 * Two things with two jobs (ui-balance: a row mixed a link, a selector and counts). On the left, the
 * text model you talk to as desktop's selected chip: tap to pick another. On the right, "Models"
 * opens the manager, where every kind (image, video, voice, transcription, search) has its row,
 * its picker and its count of downloaded models.
 */
export const ModelsSummaryRow: React.FC<Props> = ({ labels, isLoading, onPress, onPressType }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const inUse = !!labels.text && labels.text !== '—';

  return (
    <View style={styles.row} testID="models-chips">
      <AnimatedPressable
        testID="model-summary-text-open"
        hapticType="selection"
        accessibilityRole="button"
        accessibilityLabel={inUse ? `Text model: ${labels.text}` : 'Pick a text model'}
        onPress={() => (onPressType ?? onPress)('text')}
        hitSlop={CHIP_SLOP}
        style={styles.selectorPress}
      >
        <View
          testID="model-summary-text"
          // `selected`: a text model is active (tests read it rather than colours).
          accessibilityState={{ selected: inUse }}
          style={[styles.chip, inUse && styles.chipInUse]}
        >
          {inUse ? <View style={styles.liveDot} /> : <Icon name="message-square" size={14} color={colors.text} />}
          <Text numberOfLines={1} style={[styles.chipText, styles.chipTextActive, inUse && styles.chipTextInUse]}>
            {inUse ? labels.text : 'Pick a text model'}
          </Text>
          {isLoading ? <LoadingDots size={4} color={colors.primary} /> : null}
          <Icon name="chevron-down" size={14} color={inUse ? colors.primary : colors.textSecondary} />
        </View>
      </AnimatedPressable>
      <AnimatedPressable
        testID="models-summary"
        hapticType="selection"
        accessibilityRole="button"
        accessibilityLabel="All models"
        onPress={onPress}
        style={styles.link}
      >
        <Icon name="sliders" size={14} color={colors.textSecondary} />
        <Text style={styles.chipText}>Models</Text>
      </AnimatedPressable>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: SPACING.md,
    marginTop: SPACING.xs,
    marginBottom: SPACING.lg,
  },
  // The selector may shrink (a long model name ellipsizes) so the Models link always fits.
  selectorPress: { flexShrink: 1 },
  // A quiet link: no box, a 44 pt tall target.
  link: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    minHeight: 44,
  },
  chip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    height: 34,
    paddingHorizontal: SPACING.md,
    // brand Mobile profile: controls use an 8px radius.
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderLight,
    backgroundColor: cardFill(colors),
  },
  // In use: desktop's selected chip, an emerald outline and text on a faint emerald fill.
  chipInUse: {
    borderColor: colors.heroBorder,
    backgroundColor: colors.selectedFill,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: RADIUS.full,
    backgroundColor: colors.primary,
  },
  chipText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary, flexShrink: 1 },
  chipTextActive: { color: colors.text },
  chipTextInUse: { color: colors.primary, fontWeight: '500' as const },
});
