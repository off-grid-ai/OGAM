// The app's only vertical ScrollView. It keeps the focused text field above the keyboard on every
// screen: a field low on a long settings page (Default instructions in Model settings) used to sit
// under the keyboard, because React Native's own ScrollView never moves for it. Lint refuses
// React Native's ScrollView everywhere else, so a new screen cannot bring the problem back.
import React, {
  createContext,
  forwardRef,
  type RefObject,
  useContext,
  useImperativeHandle,
  useRef,
} from 'react';
import {
  ScrollView as NativeScrollView,
  TextInput,
  View,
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

/** True inside a view that lifts itself above the keyboard (AppSheet). */
export const LiftedAboveKeyboard = createContext(false);

/**
 * The scroll view inside a lifted sheet. The sheet has already moved, so adding the keyboard's height
 * again pushed the focused field out of the top of it (iPhone, the license key). The lift can shorten the
 * sheet, though, so a field that ends up below its edge is scrolled back into view.
 */
const LiftedScrollView = forwardRef<NativeScrollView, ScrollViewProps>(
  ({ onLayout, onScroll, ...props }, ref) => {
    const scroll = useRef<NativeScrollView>(null);
    const content = useRef<View>(null);
    const top = useRef(0);
    useImperativeHandle(ref, () => scroll.current as NativeScrollView);
    return (
      <NativeScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        {...props}
        innerViewRef={content as RefObject<View>} // React Native's type predates refs that start empty.
        onScroll={event => {
          top.current = event.nativeEvent.contentOffset.y;
          onScroll?.(event);
        }}
        onLayout={event => {
          onLayout?.(event);
          const shown = event.nativeEvent.layout.height;
          if (!content.current) return;
          TextInput.State.currentlyFocusedInput()?.measureLayout(
            content.current,
            (_x, y, _width, height) => {
              const below = y + height + ABOVE_KEYBOARD - (top.current + shown);
              if (below > 0) scroll.current?.scrollTo({ y: top.current + below });
            },
            () => {}, // The focused field is not in this scroll view.
          );
        }}
      />
    );
  },
);
LiftedScrollView.displayName = 'LiftedScrollView';

export const ScrollView = forwardRef<NativeScrollView, AppScrollViewProps>(
  ({ keyboardAware = true, ...props }, ref) => {
    const lifted = useContext(LiftedAboveKeyboard);
    if (lifted && keyboardAware && !props.horizontal) return <LiftedScrollView ref={ref} {...props} />;
    // A horizontal row (chips, cards) never holds the field the keyboard covers.
    return props.horizontal || !keyboardAware ? (
      // A tap acts at once here too. A sheet opened from a card in the row counts as inside it for touches, so
      // the first tap on the sheet's button only closed the keyboard (iPhone, Extend).
      <NativeScrollView ref={ref} keyboardShouldPersistTaps="handled" {...props} />
    ) : (
      <KeyboardAwareScrollView
        ref={ref as React.Ref<never>}
        bottomOffset={ABOVE_KEYBOARD}
        // A tap on Save or a row while typing acts at once instead of only closing the keyboard.
        keyboardShouldPersistTaps="handled"
        {...props}
      />
    );
  },
);
ScrollView.displayName = 'ScrollView';

export type ScrollView = NativeScrollView;
