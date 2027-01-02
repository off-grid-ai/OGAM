/**
 * Settings > UI: every control changes the app, not only its own switch.
 * Boundary faked: the phone's reduce-motion setting (AccessibilityInfo).
 */
import React from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { useSharedValue } from 'react-native-reanimated';
import { AnimatedPressable } from '../../../src/components/AnimatedPressable';
import { LivingField } from '../../../src/components/LivingField';
import { LoadingDots } from '../../../src/components/LoadingDots';
import { MarkdownText } from '../../../src/components/MarkdownText';
import { SettingsGroupScreen } from '../../../src/screens/SettingsGroupScreen';
import { SettingsScreen } from '../../../src/screens/SettingsScreen';
import { useAppStore } from '../../../src/stores';
import { withNavigatorRoutes } from '../../harness/realNavigation';

// A real React Navigation stack, as in SettingsScreen.test.tsx.
jest.unmock('@react-navigation/native');

const DEFAULTS = { textSize: 100, backgroundDots: true, animations: null, touchAnimations: true };

const openUi = async () => {
  const view = render(withNavigatorRoutes(<SettingsScreen />, { destinations: [], screens: { SettingsGroup: SettingsGroupScreen } }));
  fireEvent.press(view.getByTestId('settings-open-ui'));
  await view.findByTestId('settings-group-ui');
  return view;
};
const fontSize = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never as { fontSize: number }).fontSize;
const isOn = (node: { props: { value?: boolean; on?: boolean } }) => Boolean(node.props.on ?? node.props.value);

beforeEach(() => useAppStore.setState(DEFAULTS));
afterAll(() => useAppStore.setState(DEFAULTS));

// First: the app listens to the phone once, from its first screen.
it('Animations follows the phone until the person picks', async () => {
  const listen = AccessibilityInfo.addEventListener as jest.Mock;
  const view = await openUi();
  const phoneReducesMotion = (reduced: boolean) => act(() => {
    listen.mock.calls.filter(([event]) => event === 'reduceMotionChanged').forEach(([, heard]) => heard(reduced));
  });
  expect(isOn(view.getByLabelText('Animations'))).toBe(true);
  phoneReducesMotion(true);
  expect(isOn(view.getByLabelText('Animations'))).toBe(false);
  // Everything holds still, so a press does too.
  expect(isOn(view.getByLabelText('Touch animations'))).toBe(false);
  fireEvent(view.getByLabelText('Animations'), 'valueChange', true);
  expect(isOn(view.getByLabelText('Animations'))).toBe(true);
  fireEvent(view.getByLabelText('Animations'), 'valueChange', false);
  phoneReducesMotion(false);
  expect(isOn(view.getByLabelText('Animations'))).toBe(false);
});

it('Size makes text bigger and smaller, stops at its ends, and a tap on the number resets it', async () => {
  const view = await openUi();
  const normal = fontSize(view.getByText('Dotted background'));
  fireEvent.press(view.getByLabelText('Larger'));
  expect(view.getByText('110%')).toBeTruthy();
  expect(fontSize(view.getByText('Dotted background'))).toBeCloseTo(normal * 1.1);
  for (let i = 0; i < 10; i++) fireEvent.press(view.getByLabelText('Larger'));
  expect(view.getByText('150%')).toBeTruthy();
  fireEvent.press(view.getByLabelText('Reset size'));
  expect(fontSize(view.getByText('Dotted background'))).toBe(normal);
  for (let i = 0; i < 10; i++) fireEvent.press(view.getByLabelText('Smaller'));
  expect(view.getByText('80%')).toBeTruthy();
});

it('Size reaches chat replies', () => {
  const view = render(<MarkdownText>hello</MarkdownText>);
  const normal = fontSize(view.getByText('hello'));
  act(() => { useAppStore.getState().setTextSize(130); });
  expect(fontSize(view.getByText('hello'))).toBeCloseTo(normal * 1.3);
});

it('Animations off: the busy dots stay in place and dim in turn, so work still shows', () => {
  const dots = () => render(<LoadingDots testID="busy" />).UNSAFE_root
    .findAll(node => typeof node.type === 'string')
    .map(node => StyleSheet.flatten(node.props.style) ?? {})
    .filter(style => 'animationName' in style) as { animationName: object; animationDelay?: number }[];
  const changes = (style: { animationName: object }) => JSON.stringify(style.animationName);

  expect(dots()).toHaveLength(3);
  dots().forEach(dot => expect(changes(dot)).toContain('translateY'));

  act(() => { useAppStore.getState().setAnimations(false); });
  const still = dots();
  expect(still).toHaveLength(3);
  still.forEach(dot => {
    expect(changes(dot)).toContain('opacity');
    expect(changes(dot)).not.toContain('transform');
  });
  expect(new Set(still.map(dot => dot.animationDelay)).size).toBe(3);
});

it('turning Animations on keeps every row on the screen', async () => {
  // Reanimated keeps a value between renders; the shared fake starts it again each time.
  (useSharedValue as jest.Mock).mockImplementation((start: unknown) => React.useRef({ value: start }).current);
  useAppStore.setState({ animations: false });
  const view = await openUi();
  fireEvent(view.getByLabelText('Animations'), 'valueChange', true);
  await act(async () => {});
  ['Size', 'Dotted background', 'Animations'].forEach(row => expect(view.getByText(row)).toBeVisible());
});

it('Touch animations off dims a button instead of pressing it in', async () => {
  const view = await openUi();
  fireEvent(view.getByLabelText('Touch animations'), 'valueChange', false);
  expect(useAppStore.getState().touchAnimations).toBe(false);
  const button = render(<AnimatedPressable testID="button"><></></AnimatedPressable>);
  expect(button.UNSAFE_root.findAll(node => node.props.activeOpacity === 0.7).length).toBeGreaterThan(0);
});

it('Dotted background off takes the dots away and keeps the soft lights', async () => {
  const drawn = () => {
    const field = render(<LivingField />).UNSAFE_root;
    return {
      dots: field.findAll(node => node.props.patternUnits === 'userSpaceOnUse').length > 0,
      lights: field.findAll(node => node.props.id === 'field-glow').length > 0,
    };
  };
  expect(drawn()).toEqual({ dots: true, lights: true });
  const view = await openUi();
  fireEvent(view.getByLabelText('Dotted background'), 'valueChange', false);
  expect(drawn()).toEqual({ dots: false, lights: true });
});
