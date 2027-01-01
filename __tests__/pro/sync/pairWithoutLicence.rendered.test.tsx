/**
 * Pair on a phone without Pro (beta 5 hand test): having no licence is normal, so the screen reports nothing
 * broken. It used to say "Device replacement needs attention" and ask for the internet to load the licence's
 * devices. Protected storage that really fails is still said.
 */
import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { act, render } from '@testing-library/react-native';
import { createPairingEntitlementHostAdapter } from '../../../pro/sync/pairingEntitlementCredentialAdapter';
import { useSyncStore } from '../../../pro/sync/syncStore';
import { SyncScreen } from '../../../pro/ui/SyncScreen';

jest.unmock('@react-navigation/native');

jest.mock('react-native-tcp-socket', () => {
  const {
    createNativeTcpBoundary,
  } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

jest.mock('react-native-zeroconf', () => {
  const {
    createNativeDiscoveryBoundary,
  } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeDiscoveryBoundary() };
});

const keychain = (): { getGenericPassword: jest.Mock } => require('react-native-keychain');

async function pairScreen() {
  useSyncStore.getState().reset();
  useSyncStore.getState().setThisDevice({ id: 'this-phone', name: 'This phone', platform: 'android', version: '107', host: '127.0.0.1', port: 42069 });
  useSyncStore.getState().setStatus('running');
  const host = createPairingEntitlementHostAdapter({
    localDevice: { syncDeviceId: 'this-phone', deviceName: 'This phone', platform: 'android' },
    membershipOwner: () => null,
  });
  const ui = render(<NavigationContainer><SyncScreen /></NavigationContainer>);
  const snapshot = await host.reconcile('launch');
  act(() => useSyncStore.getState().setEntitlementReconciliation(snapshot));
  return { ui, snapshot: snapshot! };
}

it('reports nothing wrong on a phone with no licence', async () => {
  keychain().getGenericPassword.mockResolvedValue(false);

  const { ui, snapshot } = await pairScreen();

  expect(ui.queryByText(/needs attention/)).toBeNull();
  expect(ui.queryByText(snapshot.copy.title)).toBeNull();
  expect(ui.queryByText(/Connect to the internet/)).toBeNull();
});

it('still says when the licence could not be read from protected storage', async () => {
  keychain().getGenericPassword.mockRejectedValue(new Error('The keychain is locked.'));

  const { ui, snapshot } = await pairScreen();

  expect(snapshot.issue).toBe('secure_storage_unavailable');
  expect(ui.getByText(snapshot.copy.title)).toBeTruthy();
});
