// The app's only vertical ScrollView. It keeps the focused text field above the keyboard on every
// screen: a field low on a long settings page (Default instructions in Model settings) used to sit
// under the keyboard, because React Native's own ScrollView never moves for it. Lint refuses
// React Native's ScrollView everywhere else, so a new screen cannot bring the problem back.
import React, { forwardRef } from 'react';
import {
  ScrollView as NativeScrollView,
  type ScrollViewProps,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

/** Space kept between the focused field and the top of the keyboard. */
const ABOVE_KEYBOARD = 24;

export type AppScrollViewProps = ScrollViewProps & {
  /**
   * False inside a view that already moves for the keyboard (a KeyboardAvoidingView around the
   * screen): adding the keyboard's height again would leave a keyboard-tall gap under the content.
   */
  readonly keyboardAware?: boolean;
};

export const ScrollView = forwardRef<NativeScrollView, AppScrollViewProps>(
  ({ keyboardAware = true, ...props }, ref) =>
    // A horizontal row (chips, cards) never holds the field the keyboard covers.
    props.horizontal || !keyboardAware ? (
      <NativeScrollView ref={ref} {...props} />
    ) : (
      <KeyboardAwareScrollView
        ref={ref as React.Ref<never>}
        bottomOffset={ABOVE_KEYBOARD}
        // A tap on Save or a row while typing acts at once instead of only closing the keyboard.
        keyboardShouldPersistTaps="handled"
        {...props}
      />
    ),
);
ScrollView.displayName = 'ScrollView';

export type ScrollView = NativeScrollView;
