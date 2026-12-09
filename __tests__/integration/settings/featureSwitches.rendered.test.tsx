/**
 * Turning a feature off in Settings (Vault, Scribe).
 *
 * SPEC (Mac): "I should have the ability to turn it off, that's about it." Both are on until the
 * person turns one off. Off, it is gone from the app: Home has no Vault row and no Scribe card. The
 * choice is kept across launches; a launch with nothing stored has both on.
 *
 * The real App boots over the native boundary as a returning user, the real Settings switches are
 * flipped, and Home (mounted behind the tabs) is read back.
 */
import {
  installNativeBoundary,
  requireRTL,
} from '../../harness/nativeBoundary';

jest.unmock('@react-navigation/native');

jest.mock(
  'react-native-bootsplash',
  () => ({ hide: jest.fn(async () => {}) }),
  { virtual: true },
);

const STORE_KEY = 'local-llm-app-storage';
// The real App boots from cold in the first case.
jest.setTimeout(90_000);

/** The switch's rendered state: Android's native switch draws `on`, iOS's draws `value`. */
function isOn(element: { props: Record<string, unknown> }): boolean {
  return Boolean(element.props.on ?? element.props.value);
}

async function launchReturningUser(stored: Record<string, unknown> = {}) {
  installNativeBoundary();
  const React = require('react');
  const rtl = requireRTL();
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await AsyncStorage.setItem(
    STORE_KEY,
    JSON.stringify({ state: { hasCompletedOnboarding: true, ...stored }, version: 0 }),
  );
  const App = require('../../../App').default;
  const view = rtl.render(React.createElement(App));
  await rtl.waitFor(() => expect(view.queryByTestId('app-loading')).toBeNull(), {
    timeout: process.env.CI === 'true' ? 45_000 : 10_000,
  });
  await rtl.waitFor(() => expect(view.getByTestId('auto-setup-skip')).toBeTruthy());
  rtl.fireEvent.press(view.getByTestId('auto-setup-skip'));
  await rtl.waitFor(() => expect(view.getByTestId('settings-tab')).toBeTruthy());
  return { view, rtl, AsyncStorage };
}

describe('Turning Vault and Scribe off in Settings (rendered, real App)', () => {
  it('both start on; turning each off hides it on Home and is kept on disk', async () => {
    const { view, rtl, AsyncStorage } = await launchReturningUser();

    // On by default: Home has the Vault row and the Scribe card.
    await rtl.waitFor(() => expect(view.getByTestId('home-vault-card')).toBeTruthy());
    expect(view.getByTestId('feature-showcase-improve')).toBeTruthy();
    expect(view.getByTestId('feature-showcase-vault')).toBeTruthy();

    rtl.fireEvent.press(view.getByTestId('settings-tab'));
    const vault = await rtl.waitFor(() => view.getByTestId('feature-switch-vault'));
    const scribe = view.getByTestId('feature-switch-scribe');
    expect(isOn(vault)).toBe(true);
    expect(isOn(scribe)).toBe(true);

    rtl.fireEvent(vault, 'valueChange', false);
    await rtl.waitFor(() => expect(isOn(view.getByTestId('feature-switch-vault'))).toBe(false));
    rtl.fireEvent.press(view.getByTestId('home-tab'));
    await rtl.waitFor(() => expect(view.getByTestId('feature-showcase-improve')).toBeTruthy());
    expect(view.queryByTestId('home-vault-card')).toBeNull();
    expect(view.queryByTestId('feature-showcase-vault')).toBeNull();

    rtl.fireEvent.press(view.getByTestId('settings-tab'));
    rtl.fireEvent(await rtl.waitFor(() => view.getByTestId('feature-switch-scribe')), 'valueChange', false);
    await rtl.waitFor(() => expect(isOn(view.getByTestId('feature-switch-scribe'))).toBe(false));
    rtl.fireEvent.press(view.getByTestId('home-tab'));
    await rtl.waitFor(() => expect(view.getByTestId('feature-showcase')).toBeTruthy());
    expect(view.queryByTestId('feature-showcase-improve')).toBeNull();

    await rtl.waitFor(async () => {
      const saved = JSON.parse((await AsyncStorage.getItem(STORE_KEY)) ?? '{}');
      expect(saved.state.featureSwitches).toEqual({ vault: false, scribe: false });
    });

    // Back on: the row returns.
    rtl.fireEvent.press(view.getByTestId('settings-tab'));
    rtl.fireEvent(await rtl.waitFor(() => view.getByTestId('feature-switch-vault')), 'valueChange', true);
    rtl.fireEvent.press(view.getByTestId('home-tab'));
    await rtl.waitFor(() => expect(view.getByTestId('home-vault-card')).toBeTruthy());
    view.unmount();
  });

  it('a launch keeps what was turned off, and reads anything but an explicit off as on', async () => {
    const { view, rtl } = await launchReturningUser({ featureSwitches: { vault: false, scribe: 'yes' } });

    await rtl.waitFor(() => expect(view.getByTestId('feature-showcase-improve')).toBeTruthy());
    expect(view.queryByTestId('home-vault-card')).toBeNull();
    expect(view.queryByTestId('feature-showcase-vault')).toBeNull();

    rtl.fireEvent.press(view.getByTestId('settings-tab'));
    await rtl.waitFor(() => expect(isOn(view.getByTestId('feature-switch-vault'))).toBe(false));
    expect(isOn(view.getByTestId('feature-switch-scribe'))).toBe(true);
    view.unmount();
  });
});
