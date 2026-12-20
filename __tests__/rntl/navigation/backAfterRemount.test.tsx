/**
 * Back after the app tree remounts (a language change or the app lock) returns where you came from.
 *
 * Found on an 8 GB emulator (2026-12-20): after Models > Transcription, then Settings > Language,
 * picking a language and pressing Back landed on Models > Transcription, not Settings. The app keeps
 * the navigation state and remounts the container with it (App.tsx); this drives the real navigator,
 * real screens and the real container through that remount.
 */
jest.unmock('@react-navigation/native');

import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';

it('Back from Language after a remount returns to Settings, not an earlier Models visit', async () => {
  installNativeBoundary({ ram: { platform: 'android', totalBytes: 8 * GB, availBytes: 4 * GB } });
  const React = require('react');
  const rtl = requireRTL();
  const nav = require('@react-navigation/native');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { useAppStore } = require('../../../src/stores/appStore');
  const { createDownloadedModel } = require('../../utils/factories');
  const { AppNavigator } = require('../../../src/navigation/AppNavigator');
  const { stateForRemount } = require('../../../src/navigation/keptNavigationState');
  useAppStore.getState().setOnboardingComplete(true);
  useAppStore.getState().addDownloadedModel(createDownloadedModel());

  const ref = nav.createNavigationContainerRef();
  const kept: { current: unknown } = { current: undefined };
  const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
  // As App.tsx does: the state is kept on every change, and a remount starts from it.
  const tree = (key: string) => React.createElement(
    SafeAreaProvider, { initialMetrics: metrics },
    React.createElement(React.Fragment, { key },
      React.createElement(nav.NavigationContainer, {
        ref, initialState: stateForRemount(kept.current), onStateChange: (s: unknown) => { kept.current = s; },
      }, React.createElement(AppNavigator))),
  );
  const view = rtl.render(tree('en'));
  await rtl.waitFor(() => expect(ref.isReady()).toBe(true));

  await rtl.act(async () => { ref.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'transcription' } }); });
  await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('settings-tab')); });
  await rtl.act(async () => { ref.navigate('Language'); });
  expect(ref.getCurrentRoute()?.name).toBe('Language');

  view.rerender(tree('es'));
  await rtl.waitFor(() => expect(ref.isReady()).toBe(true));
  expect(ref.getCurrentRoute()?.name).toBe('Language');

  await rtl.act(async () => { ref.goBack(); });
  expect(ref.getCurrentRoute()?.name).toBe('SettingsTab');
  view.unmount();
});
