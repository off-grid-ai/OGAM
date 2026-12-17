import React from 'react';
import {
  View,
  Text,
  ViewStyle,
} from 'react-native';
import { TouchableOpacity } from './Touchable';
import { useThemedStyles } from '../theme/useThemedStyles';
import { cardSurface } from '../theme/surface';
import type { ThemeColors } from '../theme';

import { SPACING, TYPOGRAPHY } from '../constants';
interface CardProps {
  children: React.ReactNode;
  title?: string;
  subtitle?: string;
  onPress?: () => void;
  style?: ViewStyle;
  headerRight?: React.ReactNode;
  testID?: string;
}

export const Card: React.FC<CardProps> = ({
  children,
  title,
  subtitle,
  onPress,
  style,
  headerRight,
  testID,
}) => {
  const styles = useThemedStyles(createStyles);
  const Container = onPress ? TouchableOpacity : View;

  return (
    <Container
      style={[styles.card, style]}
      onPress={onPress}
      activeOpacity={onPress ? 0.7 : 1}
      testID={testID}
    >
      {(title || subtitle || headerRight) && (
        <View style={styles.header}>
          <View style={styles.headerText}>
            {title && <Text style={styles.title}>{title}</Text>}
            {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
          </View>
          {headerRight}
        </View>
      )}
      {children}
    </Container>
  );
};

const createStyles = (colors: ThemeColors) => ({
  card: {
    ...cardSurface(colors),
    padding: SPACING.lg,
  },
  header: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'flex-start' as const,
    marginBottom: SPACING.md,
  },
  headerText: {
    flex: 1,
  },
  title: {
    ...TYPOGRAPHY.title,
    fontWeight: '500' as const,
    color: colors.text,
  },
  subtitle: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
    marginTop: SPACING.xs,
  },
});
