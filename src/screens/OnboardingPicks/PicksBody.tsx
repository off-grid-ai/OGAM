/**
 * The scrolling body of a picks step. On a phone, the one scroll it always was. On a wide window
 * (tablet, iPad, DeX), the picks scroll on the left and the pictures of what is picked fill the right,
 * changing as picks change, so the window is used and shows what each pick gives.
 */
import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { ScrollView } from '../../components/ScrollView';
import { SPACING } from '../../constants';
import { useWideLayout } from '../../hooks/useWideLayout';
import { GuideTiles } from '../GuideScreen/GuideTiles';

export const PicksBody: React.FC<{
  children: React.ReactNode;
  contentStyle: StyleProp<ViewStyle>;
  /** Guide topic ids of what is picked (pickedTopics). */
  pictureIds: readonly string[];
  testID?: string;
}> = ({ children, contentStyle, pictureIds, testID }) => {
  const { wide } = useWideLayout();
  if (!wide) {
    return (
      <ScrollView contentContainerStyle={contentStyle} testID={testID}>
        {children}
      </ScrollView>
    );
  }
  return (
    <View style={rowStyle}>
      <View style={columnStyle}>
        <ScrollView contentContainerStyle={contentStyle} testID={testID}>
          {children}
        </ScrollView>
      </View>
      <View style={picturesStyle}>
        <GuideTiles ids={pictureIds} />
      </View>
    </View>
  );
};

const rowStyle: ViewStyle = { flex: 1, flexDirection: 'row' };
// Two equal halves: a long line in the picks never pushes the pictures narrower.
const columnStyle: ViewStyle = { flex: 1, flexBasis: 0, minWidth: 0 };
const picturesStyle: ViewStyle = {
  flex: 1,
  flexBasis: 0,
  minWidth: 0,
  paddingTop: SPACING.xl,
  paddingRight: SPACING.xl,
  paddingBottom: SPACING.md,
};
