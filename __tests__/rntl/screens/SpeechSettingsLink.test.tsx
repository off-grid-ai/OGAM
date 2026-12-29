/**
 * The Models screen's voice and transcription tabs are the model library. Their one link line takes
 * the person to Model settings > Voice, the single home of every speech setting (tester feedback:
 * "the settings are split"). Real navigator, real screens: only the device boundary is faked.
 */
jest.unmock('@react-navigation/native');

import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SpeechSettingsLink } from '../../../src/screens/ModelsScreen/SpeechSettingsLink';
import { ModelSettingsScreen } from '../../../src/screens/ModelSettingsScreen';
import { resetStores } from '../../utils/testHelpers';

jest.mock('@react-native-community/slider', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: (props: object) => <View {...props} /> };
});

const Stack = createNativeStackNavigator();
const Library = () => <SpeechSettingsLink />;

describe('SpeechSettingsLink', () => {
  beforeEach(() => resetStores());

  it('opens Model settings on the Voice tab', () => {
    const ref = createNavigationContainerRef<Record<string, object | undefined>>();
    const view = render(
      <NavigationContainer ref={ref}>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Library" component={Library} />
          <Stack.Screen name="ModelSettings" component={ModelSettingsScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    expect(view.queryByTestId('stt-open-picker')).toBeNull();
    fireEvent.press(view.getByTestId('speech-settings-link'));
    expect(ref.getCurrentRoute()?.name).toBe('ModelSettings');
    expect(view.getByTestId('stt-open-picker')).toBeTruthy();
  });
});
