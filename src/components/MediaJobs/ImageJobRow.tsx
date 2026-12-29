import React from 'react';
import { Image, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { RADIUS, SPACING, TYPOGRAPHY } from '../../constants';
import { UNCHECKED_PREVIEW_BLUR_RADIUS } from '../../services/contentSafety';
import type { ImageGenerationState } from '../../services/imageGenerationTypes';
import { LoadingDots } from '../LoadingDots';

const timeLeft = (ms: number): string =>
  ms < 60_000 ? t('Less than a minute left') : t('About {0} min left', Math.round(ms / 60_000));

/** The picture being made: its preview (blurred, because it is not checked yet), its words, its step and the time left. */
export const ImageJobRow: React.FC<{ state: ImageGenerationState; remainingMs: number | null }> = ({ state, remainingMs }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { previewPath, progress, status, prompt } = state;
  return (
    <View style={styles.row} testID="image-job">
      {previewPath ? (
        <Image source={{ uri: previewPath }} style={styles.preview} resizeMode="cover" blurRadius={UNCHECKED_PREVIEW_BLUR_RADIUS} testID="image-job-preview" />
      ) : (
        <View style={[styles.preview, styles.placeholder]} testID="image-progress-placeholder-icon">
          {progress ? <Icon name="image" size={20} color={colors.primary} /> : <LoadingDots testID="image-generation-working-indicator" />}
        </View>
      )}
      <View style={styles.info}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{previewPath ? 'Refining Image' : 'Generating Image'}</Text>
          {progress && <Text style={styles.steps}>{progress.step}/{progress.totalSteps}</Text>}
        </View>
        {!!prompt && <Text style={styles.detail} numberOfLines={2} testID="image-job-prompt">{prompt}</Text>}
        {!!status && <Text style={styles.detail}>{status}</Text>}
        {remainingMs !== null && <Text style={styles.detail} testID="image-job-time-left">{timeLeft(remainingMs)}</Text>}
        {progress && (
          <View style={styles.bar}>
            <View style={[styles.fill, { width: `${(progress.step / progress.totalSteps) * 100}%` }]} />
          </View>
        )}
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) => ({
  row: { flexDirection: 'row' as const, gap: SPACING.md },
  preview: { width: 100, height: 100, borderRadius: RADIUS.md, backgroundColor: colors.surfaceLight },
  placeholder: { alignItems: 'center' as const, justifyContent: 'center' as const },
  info: { flex: 1, gap: SPACING.xs },
  titleRow: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, gap: SPACING.sm },
  title: { ...TYPOGRAPHY.body, color: colors.text, flexShrink: 1 },
  steps: { ...TYPOGRAPHY.bodySmall, color: colors.primary },
  detail: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  bar: { height: 4, marginTop: SPACING.xs, backgroundColor: colors.surfaceLight, borderRadius: RADIUS.xs, overflow: 'hidden' as const },
  fill: { height: '100%' as const, backgroundColor: colors.primary, borderRadius: RADIUS.xs },
});
