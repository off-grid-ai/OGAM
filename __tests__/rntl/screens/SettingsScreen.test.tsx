/**
 * SettingsScreen Tests
 *
 * Tests for the settings screen including:
 * - Title and version display
 * - Navigation items
 * - Theme selector
 * - Privacy section
 */

import React from 'react';
import { Alert, Linking } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { SUPPORT_EMAIL } from '../../../src/utils/support';
// Import the SAME shared URL constants the screen uses, so the tap assertions ride on the
// single source of truth (test-side DRY) rather than re-hardcoding the URL strings.
import { FOLLOW_X_URL, SLACK_INVITE_URL } from '../../../src/utils/sharePrompt';

import { ChoiceSheetHost } from '../../../src/components/ChoiceSheet';
import { SettingsScreen } from '../../../src/screens/SettingsScreen';
import { SettingsGroupScreen } from '../../../src/screens/SettingsGroupScreen';
import { useAppStore } from '../../../src/stores/appStore';
import { withNavigatorRoutes } from '../../harness/realNavigation';
import { setCatalog } from '@offgrid/i18n';
import { applyAppLanguage } from '../../../src/i18n/appLanguage';

// The screen runs on a real React Navigation stack (inside a parent stack, as the Settings tab sits
// inside the app's root stack), on the real app store and the real components. The version on screen
// comes from the BUILD (Android versionName / iOS MARKETING_VERSION) via react-native-device-info,
// which jest.setup fakes at that native boundary. package.json is the live production version and is
// deliberately not what the app reads - see src/utils/appVersion.ts.
jest.unmock('@react-navigation/native');

// The device disk (the feedback mail reports its free space).
jest.mock('react-native-fs', () => {
  const { defaultNativeFileSystemBoundary: boundary } = require('../../harness/nativeFileSystem');
  return { __esModule: true, default: boundary.module, ...boundary.module };
});

// 'Main' is the tabs: Document search opens the Models tab's Documents.
const SETTINGS_ROUTES = [
  'Language', 'FeaturesSettings', 'ModelSettings', 'Main', 'EngineUpdates', 'RemoteServers', 'Gateway', 'SecuritySettings', 'StorageSettings', 'DeviceInfo',
];

const renderSettings = () =>
  render(
    // The choice sheet sits above every screen, as in App.tsx.
    <>
      {withNavigatorRoutes(<SettingsScreen />, {
        destinations: SETTINGS_ROUTES,
        screens: { SettingsGroup: SettingsGroupScreen },
        parentDestinations: ['Onboarding'],
      })}
      <ChoiceSheetHost />
    </>,
  );

describe('SettingsScreen', () => {
  beforeEach(() => {
    const app = useAppStore.getState();
    app.setHasRegisteredPro(false);
    app.setProBannerDismissed(false);
    app.setOnboardingComplete(true);
  });

  it('reads in the app language, row descriptions included', () => {
    // Hand test 2026-11-19: in Spanish the row titles changed and their descriptions stayed English.
    applyAppLanguage('es');
    try {
      const { getByText, getByTestId, queryByText } = renderSettings();
      fireEvent.press(getByTestId('settings-open-models'));
      expect(getByText('Instrucciones, respuestas y velocidad')).toBeTruthy();
      expect(queryByText('Instructions, replies, and speed')).toBeNull();
    } finally {
      setCatalog('en', null);
    }
  });

  it('shows the Pro upsell banner when Pro is not active and not dismissed', () => {
    const { getByText } = renderSettings();
    expect(
      getByText('Keep your work in context with memory, Sync, and actions you approve.'),
    ).toBeTruthy();
  });

  it('hides the Pro upsell banner once Pro is active', () => {
    useAppStore.getState().setHasRegisteredPro(true);
    const { queryByText } = renderSettings();
    expect(queryByText(/democratized/i)).toBeNull();
  });

  it('renders "Settings" title', () => {
    const { getByText } = renderSettings();
    expect(getByText('Settings')).toBeTruthy();
  });

  it('renders version number', () => {
    const { getByText } = renderSettings();
    expect(getByText(/Version 0\.0\.103/)).toBeTruthy();
  });

  it('does not render the removed Voice Transcription / Text to Speech rows', () => {
    const { queryByText } = renderSettings();
    expect(queryByText('Voice Transcription')).toBeNull();
    expect(queryByText('Text to Speech')).toBeNull();
    expect(queryByText('On-device speech to text')).toBeNull();
  });

  // Mac, 28 Dec 2026: "there is literally too much here. we need to group". Every row keeps its place one tap in.
  it.each([
    ['General', 'Language', 'Language'],
    ['General', 'Features', 'FeaturesSettings'],
    ['Models', 'Model settings', 'ModelSettings'],
    ['Models', 'Document search', 'Main'],
    ['Models', 'Engine updates', 'EngineUpdates'],
    ['Connections', 'Remote servers', 'RemoteServers'],
    ['Connections', 'Gateway', 'Gateway'],
    ['Privacy & storage', 'Security', 'SecuritySettings'],
    ['Privacy & storage', 'Storage', 'StorageSettings'],
    ['Privacy & storage', 'Device information', 'DeviceInfo'],
  ])('%s holds %s, which opens its own screen', async (group, row, route) => {
    const { getByText, queryByText, findByText, findByTestId } = renderSettings();
    expect(queryByText(row)).toBeNull();
    fireEvent.press(getByText(group));
    fireEvent.press(await findByText(row));
    expect(await findByTestId(`route-${route}`)).toBeTruthy();
  });

  it('Back from a group returns to Settings', async () => {
    const { getByText, getByLabelText, findByTestId, queryByTestId } = renderSettings();
    fireEvent.press(getByText('Privacy & storage'));
    expect(await findByTestId('settings-group-privacy')).toBeTruthy();
    fireEvent.press(getByLabelText('Back'));
    await waitFor(() => expect(queryByTestId('settings-group-privacy')).toBeNull());
    expect(getByText('Privacy & storage')).toBeTruthy();
  });

  it('UI picks the appearance in place', async () => {
    const { getByText, findByTestId } = renderSettings();
    fireEvent.press(getByText('UI'));
    fireEvent.press(await findByTestId('theme-option-dark'));
    expect(await findByTestId('theme-option-dark')).toBeSelected();
    expect(useAppStore.getState().themeMode).toBe('dark');
    fireEvent.press(await findByTestId('theme-option-system'));
  });

  it('Analytics opens with both consent toggles off by default', async () => {
    const { getByText, getByLabelText, findByTestId } = renderSettings();
    fireEvent.press(getByText('Analytics'));
    await findByTestId('settings-analytics');
    expect(Boolean(getByLabelText('Anonymous stats').props.on ?? getByLabelText('Anonymous stats').props.value)).toBe(false);
    expect(Boolean(getByLabelText('Crash reports').props.on ?? getByLabelText('Crash reports').props.value)).toBe(false);
    expect(getByText('What we share')).toBeTruthy();
    expect(getByText('Report a problem')).toBeTruthy();
  });

  it('renders about section text', () => {
    const { getByText } = renderSettings();
    expect(getByText('About')).toBeTruthy();
    expect(getByText(/Version/)).toBeTruthy();
  });

  it('Community opens with the Follow-on-X and Join-Slack items', async () => {
    const { getByText, getByTestId, findByText } = renderSettings();
    fireEvent.press(getByText('Community'));
    expect(await findByText('Follow @alichherawalla on X')).toBeTruthy();
    // The two affordances are present and tappable.
    expect(getByTestId('follow-on-x')).toBeTruthy();
    expect(getByTestId('join-slack')).toBeTruthy();
  });

  it('opens the X profile URL when Follow-on-X is tapped', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const { getByText, findByTestId } = renderSettings();
    fireEvent.press(getByText('Community'));
    fireEvent.press(await findByTestId('follow-on-x'));
    // Terminal artifact of a link tap: the OS is handed the exact X profile URL (the shared constant).
    expect(openURL).toHaveBeenCalledWith(FOLLOW_X_URL);
    openURL.mockRestore();
  });

  it('opens the Slack invite URL when Join-Slack is tapped', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const { getByText, findByTestId } = renderSettings();
    fireEvent.press(getByText('Community'));
    fireEvent.press(await findByTestId('join-slack'));
    expect(openURL).toHaveBeenCalledWith(SLACK_INVITE_URL);
    openURL.mockRestore();
  });

  it('sends feedback to Slack with the device details copied', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _msg, buttons) => {
      buttons?.find(b => b.text === 'Open Slack')?.onPress?.();
    });
    const { getByText, findByText, findByTestId } = renderSettings();

    fireEvent.press(getByText('Community'));
    fireEvent.press(await findByText('Send feedback'));
    // The sheet's own row: the Community section behind it has one with the same words.
    fireEvent.press(await findByTestId('choice-slack'));

    await waitFor(() => {
      expect(openURL).toHaveBeenCalledWith(SLACK_INVITE_URL);
    });
    expect(alert).toHaveBeenCalledWith('Your details are copied', expect.any(String), expect.any(Array), expect.any(Object));
    openURL.mockRestore();
    alert.mockRestore();
  });

  it('sends feedback by email to the support address when the person picks email', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const { getByText, findByText } = renderSettings();

    fireEvent.press(getByText('Community'));
    fireEvent.press(await findByText('Send feedback'));
    fireEvent.press(await findByText('Email us'));

    await waitFor(() => {
      expect(openURL.mock.calls[0]?.[0]).toContain(`mailto:${SUPPORT_EMAIL}?`);
    });
    openURL.mockRestore();
  });

  it('no longer renders the removed Connectors row', () => {
    const { queryByText } = renderSettings();
    // Pro Tools was removed from Settings — it must not surface (mirrors the Voice/TTS removal guard).
    expect(queryByText('Connectors')).toBeNull();
  });

  it('keeps Reset Onboarding in development mode without the removed checklist reset', () => {
    const { getByText, queryByText } = renderSettings();
    expect(getByText('Reset onboarding')).toBeTruthy();
    expect(queryByText('Reset Onboarding Checklist')).toBeNull();
  });

  it('resets onboarding and returns the root stack to Onboarding on Reset Onboarding press', async () => {
    const { getByText, findByTestId } = renderSettings();
    fireEvent.press(getByText('Reset onboarding'));

    expect(useAppStore.getState().hasCompletedOnboarding).toBe(false);
    expect(await findByTestId('route-Onboarding')).toBeTruthy();
  });
});
