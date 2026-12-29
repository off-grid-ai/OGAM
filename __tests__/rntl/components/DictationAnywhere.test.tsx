/**
 * Settings > Speak in any app (Android): every control that jumps to Android's settings reaches the native
 * module without closing the app.
 *
 * Boundary faked: the DictationKeyboard native module only. It behaves like the real bridge: its two
 * zero-argument methods throw "Exception in HostFunction" when given an argument, which is what closed the
 * app when a press event was handed straight to them (0.0.136, Model settings).
 */
import React from 'react';
import { Linking, NativeModules, Platform } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/** A zero-argument native method, as the bridge enforces it. */
const zeroArgMethod = () =>
  jest.fn((...args: unknown[]) => {
    if (args.length > 0) throw new Error('Exception in HostFunction');
  });

/** The one fake module the component reads when it loads; each test sets what Android reports. */
const native = {
  hasBubble: jest.fn(),
  isBubbleOn: jest.fn(),
  isKeyboardOn: jest.fn(),
  showKeyboardPicker: zeroArgMethod(),
  openBubbleSettings: zeroArgMethod(),
};
(NativeModules as Record<string, unknown>).DictationKeyboard = native;
// Loaded after the fake is in place: the component reads the module once, when it loads.
const { DictationAnywhere } = require('../../../src/components/settings/DictationAnywhere') as typeof import('../../../src/components/settings/DictationAnywhere');

const originalPlatform = Platform.OS;
const setOS = (os: string) => Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
const rowStyles = { toggleRow: {}, toggleInfo: {}, toggleLabel: {}, toggleDesc: {} };

function renderWith(state: { hasBubble: boolean; bubble: boolean; keyboard: boolean }) {
  native.hasBubble.mockResolvedValue(state.hasBubble);
  native.isBubbleOn.mockResolvedValue(state.bubble);
  native.isKeyboardOn.mockResolvedValue(state.keyboard);
  const setAlert = jest.fn();
  render(<DictationAnywhere styles={rowStyles} setAlert={setAlert} />);
  return setAlert;
}

beforeEach(() => {
  setOS('android');
  native.showKeyboardPicker.mockClear();
  native.openBubbleSettings.mockClear();
});
afterAll(() => {
  setOS(originalPlatform);
  delete (NativeModules as Record<string, unknown>).DictationKeyboard;
});

it('"Switch to the dictation keyboard now" opens the keyboard picker without closing the app', async () => {
  renderWith({ hasBubble: false, bubble: false, keyboard: false });
  await waitFor(() => expect(native.isKeyboardOn).toHaveBeenCalled());
  expect(() => fireEvent.press(screen.getByTestId('dictation-keyboard-switch'))).not.toThrow();
  expect(native.showKeyboardPicker).toHaveBeenCalledTimes(1);
});

it('holding "Dictation keyboard" opens the keyboard picker without closing the app', async () => {
  renderWith({ hasBubble: false, bubble: false, keyboard: true });
  await waitFor(() => expect(screen.getByText('In use now. Tap to switch keyboards.')).toBeTruthy());
  expect(() => fireEvent(screen.getByTestId('dictation-keyboard-settings'), 'longPress')).not.toThrow();
  expect(native.showKeyboardPicker).toHaveBeenCalledTimes(1);
});

it('with the bubble on, its row opens the bubble settings without closing the app', async () => {
  renderWith({ hasBubble: true, bubble: true, keyboard: true });
  await waitFor(() => expect(screen.getByTestId('dictation-bubble-settings')).toBeTruthy());
  await waitFor(() => expect(screen.getByText('On. A mic shows beside your keyboard in any app.')).toBeTruthy());
  expect(() => fireEvent.press(screen.getByTestId('dictation-bubble-settings'))).not.toThrow();
  expect(native.openBubbleSettings).toHaveBeenCalledTimes(1);
});

it('with the bubble off, its row explains first and "Open settings" then opens the bubble settings', async () => {
  const setAlert = renderWith({ hasBubble: true, bubble: false, keyboard: true });
  await waitFor(() => expect(screen.getByTestId('dictation-bubble-settings')).toBeTruthy());
  fireEvent.press(screen.getByTestId('dictation-bubble-settings'));
  expect(native.openBubbleSettings).not.toHaveBeenCalled();
  const alert = setAlert.mock.calls[0][0];
  const open = alert.buttons.find((b: { text: string }) => b.text === 'Open settings');
  expect(() => open.onPress()).not.toThrow();
  expect(native.openBubbleSettings).toHaveBeenCalledTimes(1);
});

it('tapping "Dictation keyboard" while it is in use opens the keyboard picker', async () => {
  renderWith({ hasBubble: false, bubble: false, keyboard: true });
  await waitFor(() => expect(screen.getByText('In use now. Tap to switch keyboards.')).toBeTruthy());
  expect(() => fireEvent.press(screen.getByTestId('dictation-keyboard-settings'))).not.toThrow();
  expect(native.showKeyboardPicker).toHaveBeenCalledTimes(1);
});

it('tapping "Dictation keyboard" before it is on opens Android\'s keyboard list', async () => {
  const sendIntent = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
  renderWith({ hasBubble: false, bubble: false, keyboard: false });
  await waitFor(() => expect(native.isKeyboardOn).toHaveBeenCalled());
  fireEvent.press(screen.getByTestId('dictation-keyboard-settings'));
  expect(sendIntent).toHaveBeenCalledWith('android.settings.INPUT_METHOD_SETTINGS');
  expect(native.showKeyboardPicker).not.toHaveBeenCalled();
  sendIntent.mockRestore();
});

it('when Android cannot open its keyboard list, the keyboard picker opens instead without closing the app', async () => {
  const sendIntent = jest.spyOn(Linking, 'sendIntent').mockRejectedValue(new Error('No activity found'));
  renderWith({ hasBubble: false, bubble: false, keyboard: false });
  await waitFor(() => expect(native.isKeyboardOn).toHaveBeenCalled());
  fireEvent.press(screen.getByTestId('dictation-keyboard-settings'));
  await waitFor(() => expect(native.showKeyboardPicker).toHaveBeenCalledTimes(1));
  sendIntent.mockRestore();
});

it('"Not now" closes the bubble explanation and opens nothing', async () => {
  const setAlert = renderWith({ hasBubble: true, bubble: false, keyboard: true });
  await waitFor(() => expect(screen.getByTestId('dictation-bubble-settings')).toBeTruthy());
  fireEvent.press(screen.getByTestId('dictation-bubble-settings'));
  const notNow = setAlert.mock.calls[0][0].buttons.find((b: { text: string }) => b.text === 'Not now');
  notNow.onPress();
  expect(setAlert).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }));
  expect(native.openBubbleSettings).not.toHaveBeenCalled();
});

it('when Android cannot say what is on, the rows still show, as off', async () => {
  native.hasBubble.mockRejectedValue(new Error('unavailable'));
  native.isBubbleOn.mockRejectedValue(new Error('unavailable'));
  native.isKeyboardOn.mockRejectedValue(new Error('unavailable'));
  render(<DictationAnywhere styles={rowStyles} setAlert={jest.fn()} />);
  await waitFor(() => expect(native.isKeyboardOn).toHaveBeenCalled());
  expect(screen.getByText('Switch to the dictation keyboard now')).toBeTruthy();
  expect(screen.queryByTestId('dictation-bubble-settings')).toBeNull();
});
