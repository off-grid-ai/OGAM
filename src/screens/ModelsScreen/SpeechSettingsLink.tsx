import React from 'react';
import { Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { TouchableOpacity } from '../../components/Touchable';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { SPACING, TYPOGRAPHY } from '../../constants';
import type { RootStackParamList } from '../../navigation/types';

/**
 * The Models screen's voice and transcription tabs are the model library (search, download, delete).
 * Everything you set about speech, both ways, lives on Model settings > Voice: this line takes you
 * there, so the two never feel like rival homes for the same settings.
 */
export const SpeechSettingsLink: React.FC<{ testID?: string }> = ({ testID = 'speech-settings-link' }) => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={() => navigation.navigate('ModelSettings', { tab: 'voice' })}
      accessibilityRole="link"
      testID={testID}
    >
      <Icon name="sliders" size={13} color={colors.primary} />
      <Text style={styles.text}>Transcription and voice settings</Text>
      <Icon name="chevron-right" size={14} color={colors.primary} />
    </TouchableOpacity>
  );
};

const createStyles = (colors: ThemeColors) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    // The library panels' own content edge, so the line sits over their banner and cards.
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.xs,
  },
  text: { ...TYPOGRAPHY.bodySmall, color: colors.primary },
});
