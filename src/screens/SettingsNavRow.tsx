import React from 'react';
import { Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { AnimatedListItem } from '../components/AnimatedListItem';
import type { ThemeColors } from '../theme';
import type { createStyles } from './SettingsScreen.styles';

interface SettingsNavRowProps {
  item: { icon: string; title: string; desc: string };
  index: number;
  focusTrigger: number;
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  style: StyleProp<ViewStyle>;
  onPress: () => void;
  testID?: string;
}

/** One Settings row that opens a page: icon, name, one line, chevron. */
export const SettingsNavRow: React.FC<SettingsNavRowProps> = ({ item, index, focusTrigger, styles, colors, style, onPress, testID }) => (
  <AnimatedListItem
    index={index}
    staggerMs={40}
    trigger={focusTrigger}
    style={style}
    onPress={onPress}
    testID={testID}
    // Said in words. A grouped row builds its label from its children, and on iOS an icon
    // child gives its glyph ("\uf193, Security", hand test 40) whatever label it carries.
    accessibilityRole="button"
    accessibilityLabel={`${item.title}. ${item.desc}`}
  >
    <View style={styles.navItemIcon}>
      <Icon name={item.icon} size={16} color={colors.textSecondary} />
    </View>
    <View style={styles.navItemContent}>
      <Text style={styles.navItemTitle}>{item.title}</Text>
      {/* One line at the normal size; larger text, or a longer language, may take a second instead of being cut. */}
      <Text style={styles.navItemDesc} numberOfLines={2}>{item.desc}</Text>
    </View>
    <Icon name="chevron-right" size={16} color={colors.textMuted} />
  </AnimatedListItem>
);
