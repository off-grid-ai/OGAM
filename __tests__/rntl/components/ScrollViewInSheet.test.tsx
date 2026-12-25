/**
 * A sheet lifts itself above the keyboard. Its scroll view must not add the keyboard's height again: on an
 * iPhone that pushed the license key box out of the top of the sheet.
 */
import React from 'react';
import { ScrollView as NativeScrollView, TextInput, View } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { AppSheet } from '../../../src/components/AppSheet';
import { ScrollView } from '../../../src/components/ScrollView';

// The library's own jest mock is React Native's ScrollView, so the two could not be told apart.
jest.mock('react-native-keyboard-controller', () => {
  const { createElement, forwardRef } = require('react');
  const { ScrollView: Native } = require('react-native');
  return { KeyboardAwareScrollView: forwardRef((props: object, ref: unknown) => createElement(Native, { ...props, ref })) };
});

const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } });

describe('ScrollView inside a sheet', () => {
  afterEach(() => jest.restoreAllMocks());

  const inSheet = () =>
    render(
      <AppSheet visible onClose={() => {}} title="Enter your license key">
        <ScrollView testID="form"><TextInput testID="key" /></ScrollView>
      </AppSheet>,
    );

  it('does not move for the keyboard a second time', () => {
    expect(inSheet().UNSAFE_queryByType(KeyboardAwareScrollView as never)).toBeNull();
  });

  it('still moves for the keyboard on a full screen', () => {
    const view = render(<View><ScrollView><TextInput /></ScrollView></View>);
    expect(view.UNSAFE_queryByType(KeyboardAwareScrollView as never)).not.toBeNull();
  });

  it.each([
    ['scrolls to a field the shorter sheet would cut off', 400, 40, [{ y: 264 }]],
    ['stays put when the field is in view', 60, 40, []],
  ])('%s', (_what, y, height, scrolls) => {
    const scrollTo = jest.fn();
    jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({
      measureLayout: (_in: unknown, done: (...box: number[]) => void) => done(0, y, 280, height),
    } as never);
    const view = inSheet();
    // The device's part of a scroll view, which React Native's jest mock leaves empty.
    const native = view.UNSAFE_getByType(NativeScrollView);
    native.instance.scrollTo = scrollTo;
    native.props.innerViewRef.current = {};
    fireEvent(view.getByTestId('form'), 'layout', layout(200));
    expect(scrollTo.mock.calls.map(call => call[0])).toEqual(scrolls);
  });
});
