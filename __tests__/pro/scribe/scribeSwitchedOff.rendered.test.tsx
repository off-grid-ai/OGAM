/**
 * Scribe turned off in Settings.
 *
 * SPEC: off, Scribe is gone from text boxes: a selection offers no Improve, and the Improve screen,
 * if something opens it anyway, is left at once. Back on, Improve is offered again.
 *
 * The real Scribe bar and Improve screen in a real navigator over the real app store.
 */
jest.unmock('@react-navigation/native');

import type React from 'react';
import { installNativeBoundary, GB, requireRTL } from '../../harness/nativeBoundary';
import { proIsPresent, requirePro } from '../helpers/requirePro';

type ScreenModule = typeof import('../../../pro/scribe/ui/ImproveScreen');
type BarModule = typeof import('../../../pro/scribe/ui/ScribeInputBar');

const describePro = proIsPresent() ? describe : describe.skip;

const DRAFT = 'Hi Sam, pls send me the report today. Thanks!';
const SELECTION = { start: 8, end: 36 };

function setScribe(on: boolean): void {
  const { useAppStore } = require('../../../src/stores/appStore');
  const { act } = requireRTL();
  act(() => useAppStore.getState().setFeatureSwitch('scribe', on));
}

/** A composer with a selection and the Scribe bar above it; Improve one route away. */
function openComposer() {
  installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  const rtl = requireRTL();
  const ReactRuntime = require('react') as typeof React;
  const { Text } = require('react-native');
  const { NavigationContainer, createNavigationContainerRef } = require('@react-navigation/native');
  const { createNativeStackNavigator } = require('@react-navigation/native-stack');
  const { ImproveScreen } = requirePro<ScreenModule>('@offgrid/pro/scribe/ui/ImproveScreen')!;
  const { ScribeInputBar } = requirePro<BarModule>('@offgrid/pro/scribe/ui/ScribeInputBar')!;
  const Stack = createNativeStackNavigator();
  const ref = createNavigationContainerRef();
  const Composer: React.FC = () =>
    ReactRuntime.createElement(
      ReactRuntime.Fragment,
      null,
      ReactRuntime.createElement(ScribeInputBar, { text: DRAFT, selection: SELECTION, onChangeText: () => undefined }),
      ReactRuntime.createElement(Text, { testID: 'composer' }, DRAFT),
    );
  const view = rtl.render(
    ReactRuntime.createElement(
      NavigationContainer,
      { ref },
      ReactRuntime.createElement(
        Stack.Navigator,
        { screenOptions: { headerShown: false } },
        ReactRuntime.createElement(Stack.Screen, { name: 'Composer', component: Composer }),
        ReactRuntime.createElement(Stack.Screen, { name: 'ScribeImprove', component: ImproveScreen }),
      ),
    ),
  );
  return {
    rtl,
    view,
    route: () => ref.getCurrentRoute()?.name as string | undefined,
    open: (name: string, params: object) => ref.navigate(name, params),
  };
}

describePro('Scribe turned off in Settings', () => {
  afterEach(() => setScribe(true));

  it('a selection offers Improve while Scribe is on, and nothing once it is off', () => {
    const { view } = openComposer();
    expect(view.getByTestId('scribe-improve-selection')).toBeTruthy();

    setScribe(false);
    expect(view.queryByTestId('scribe-improve-selection')).toBeNull();
    expect(view.queryByTestId('scribe-bar')).toBeNull();

    setScribe(true);
    expect(view.getByTestId('scribe-improve-selection')).toBeTruthy();
  });

  it('Improve, opened while Scribe is off, is left at once', async () => {
    const { rtl, route, open } = openComposer();
    setScribe(false);
    rtl.act(() => open('ScribeImprove', { text: DRAFT }));
    await rtl.waitFor(() => expect(route()).toBe('Composer'));
  });
});
