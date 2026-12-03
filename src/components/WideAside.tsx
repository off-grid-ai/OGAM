/**
 * A short page on a wide window (tablet, iPad, DeX): its own content on the left, and on the right
 * real screens of what it is for (guide pictures), each opening its guide page. So a page with a few
 * settings still fills the window and shows what those settings give you. A phone shows the page alone.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/types';
import { SPACING } from '../constants';
import { useWideLayout } from '../hooks/useWideLayout';
import { GuideTiles } from '../screens/GuideScreen/GuideTiles';

export const WideAside: React.FC<{
  children: React.ReactNode;
  /** Guide topic ids whose pictures sit beside the page. */
  pictureIds: readonly string[];
}> = ({ children, pictureIds }) => {
  const { wide } = useWideLayout();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  if (!wide) return <>{children}</>;
  return (
    <View style={styles.row}>
      <View style={styles.column}>{children}</View>
      <View style={[styles.column, styles.aside]}>
        <GuideTiles ids={pictureIds} only onPick={id => navigation.push('GuideTopic', { id })} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row' },
  column: { flex: 1, flexBasis: 0, minWidth: 0 },
  aside: { paddingTop: SPACING.lg, paddingRight: SPACING.xl, paddingBottom: SPACING.xl },
});
