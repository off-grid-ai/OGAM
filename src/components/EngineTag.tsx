import React from 'react';
import { Text, View } from 'react-native';
import { CHAT_ENGINE_NAMES, type ChatEngine } from '@offgrid/models';
import { useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { RADIUS, SPACING, TYPOGRAPHY } from '../constants';

/** The engine a chat model runs on, wherever the model is named: the same model can be here for two of them. */
export const EngineTag: React.FC<{ engine: ChatEngine }> = ({ engine }) => {
  const styles = useThemedStyles(createStyles);
  return <View style={styles.tag} testID={`engine-tag-${engine}`}><Text style={styles.text} numberOfLines={1}>{CHAT_ENGINE_NAMES[engine]}</Text></View>;
};

const createStyles = (colors: ThemeColors) => ({
  tag: { flexShrink: 0, paddingHorizontal: SPACING.xs, borderRadius: RADIUS.xs, backgroundColor: colors.surfaceLight },
  text: { ...TYPOGRAPHY.metaSmall, color: colors.textSecondary },
});
