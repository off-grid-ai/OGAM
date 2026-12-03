/**
 * The scrolling body of a picks step. On a phone, the one scroll it always was. On a wide window
 * (tablet, iPad, DeX), the picks scroll on the left and the pictures of what is picked fill the right,
 * changing as picks change, so the window is used and shows what each pick gives. Held upright the
 * halves would be narrow, so the picks sit on top at their own height and the pictures fill below.
 */
import React, { useState } from 'react';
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
  const { wide, portrait } = useWideLayout();
  // Stacked, the picks are as tall as their content (measured), shrinking to scroll if they outgrow it.
  const [picksHeight, setPicksHeight] = useState<number | undefined>(undefined);
  if (!wide) {
    return (
      <ScrollView contentContainerStyle={contentStyle} testID={testID}>
        {children}
      </ScrollView>
    );
  }
  if (portrait) {
    return (
      <View style={stackStyle}>
        <ScrollView
          style={[stackedPicksStyle, { height: picksHeight }]}
          contentContainerStyle={contentStyle}
          onContentSizeChange={(_w: number, h: number) => setPicksHeight(h)}
          // Picks have no text field; the keyboard spacer would count as content and leave a gap.
          keyboardAware={false}
          testID={testID}
        >
          {children}
        </ScrollView>
        <View style={stackedPicturesStyle}>
          <GuideTiles ids={pictureIds} />
        </View>
      </View>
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
const stackStyle: ViewStyle = { flex: 1 };
// The picks take their own height (scrolling if they outgrow the window); the pictures take the rest.
const stackedPicksStyle: ViewStyle = { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' };
const stackedPicturesStyle: ViewStyle = {
  flex: 1,
  minHeight: 320,
  paddingHorizontal: SPACING.xl,
  paddingBottom: SPACING.md,
};
