/**
 * Vault AutoFill on Android, as the person uses it.
 *
 * SPEC: Android's autofill asks Off Grid AI for a login (a tapped suggestion, or "Off Grid Vault"),
 * or offers one the person just typed for saving. The app opens Vault AutoFill, which asks to unlock
 * straight away.
 * - A tapped suggestion fills that login as soon as the vault opens, and the screen goes away.
 * - "Off Grid Vault" lists the logins for that site or app first, then every other login, with
 *   search across all of them. Tapping one fills it. A suggestion whose login was deleted says so and
 *   offers the list.
 * - Leaving without choosing answers with nothing, so the other app's fields stay as they were.
 * - Saving: a new login is saved with the site (or the app, as androidapp://<package>) as its
 *   website; a new password for a saved account updates only the password; a login already saved as
 *   typed says so and saves nothing. "Not now" saves nothing.
 * - Without Pro there is no Vault AutoFill: the request is answered with nothing and Vault's guide
 *   page opens.
 * - Vault offers "Use Vault for AutoFill" until Off Grid AI is the phone's AutoFill. Turning it on
 *   asks the phone, and once it is on the open vault's logins (never passwords) are handed over.
 *
 * The real Vault screens and Vault AutoFill screen in a real navigator, the real request flow
 * (src/services/vaultAutofillEntry.ts) and the real phoneVault with @offgrid/sync's seal. Device
 * boundaries only: the disk (memfs-backed react-native-fs), the Keychain (the stateful
 * deviceKeychain fake) and the OffgridVaultAutofill native module (the Android service's side).
 */
jest.unmock('@react-navigation/native');
jest.mock('react-native-keychain', () => require('../../harness/deviceKeychain').deviceKeychainModule());

import type React from 'react';
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';
import { resetKeychainWrites } from '../../harness/deviceKeychain';
import { resetKeychain } from '../../harness/keyedRemoteServer';
import { proIsPresent, requirePro } from '../helpers/requirePro';
import type { VaultAutofillRequest } from '../../../src/services/vaultAutofillEntry';
import type { AutofillLogin } from '../../../src/services/vaultAutofill';

type VaultModule = typeof import('../../../pro/vault/phoneVault');
type ListModule = typeof import('../../../pro/vault/ui/VaultScreen');
type AutofillModule = typeof import('../../../pro/vault/ui/VaultAutofillScreen');
type EntryModule = typeof import('../../../src/services/vaultAutofillEntry');

const describePro = proIsPresent() ? describe : describe.skip;

/** The Android side: what the autofill service hands the app and what the app answers. */
interface AndroidAutofill {
  offer(request: Omit<VaultAutofillRequest, 'id'>): string;
  answers: { id: string; credential: { username: string; password: string } | null }[];
  handed: AutofillLogin[][];
  selected: boolean;
  requests: number;
}

let nextId = 0;

function installAndroid(): {
  android: AndroidAutofill;
  vault: VaultModule['phoneVault'];
  phone: ReturnType<typeof installNativeBoundary>;
} {
  resetKeychain();
  resetKeychainWrites();
  const phone = installNativeBoundary({ fs: true });
  const RN = require('react-native');
  Object.defineProperty(RN.Platform, 'OS', { value: 'android', configurable: true });
  let pending: VaultAutofillRequest | null = null;
  const android: AndroidAutofill = {
    offer: request => {
      pending = { ...request, id: `request-${++nextId}` };
      return pending.id;
    },
    answers: [],
    handed: [],
    selected: false,
    requests: 0,
  };
  RN.NativeModules.OffgridVaultAutofill = {
    takePending: async () => {
      const request = pending;
      pending = null;
      return request;
    },
    finish: async (id: string, credential: { username: string; password: string } | null) => {
      android.answers.push({ id, credential });
      return true;
    },
    replaceLogins: async (logins: AutofillLogin[]) => {
      android.handed.push(JSON.parse(JSON.stringify(logins)));
      return logins.length;
    },
    setEnabled: async () => undefined,
    getServiceState: async () => ({ supported: true, selected: android.selected }),
    requestService: async () => {
      android.requests += 1;
      return true;
    },
    addListener: () => undefined,
    removeListeners: () => undefined,
  };
  const { phoneVault } = requirePro<VaultModule>('@offgrid/pro/vault/phoneVault')!;
  return { android, vault: phoneVault, phone };
}

/** The app: Vault, Vault AutoFill and the guide, in a real stack, with the request flow running. */
function openApp(withAutofillRoute = true) {
  const rtl = requireRTL();
  const ReactRuntime = require('react') as typeof React;
  const { NavigationContainer, createNavigationContainerRef } = require('@react-navigation/native');
  const { createNativeStackNavigator } = require('@react-navigation/native-stack');
  const { VaultScreen } = requirePro<ListModule>('@offgrid/pro/vault/ui/VaultScreen')!;
  const { VaultAutofillScreen } = requirePro<AutofillModule>('@offgrid/pro/vault/ui/VaultAutofillScreen')!;
  const entry = require('../../../src/services/vaultAutofillEntry') as EntryModule;
  const navigation = createNavigationContainerRef();
  const Stack = createNativeStackNavigator();
  const routes = ['Vault', 'GuideTopic', 'VaultItem', 'SyncSharingSettings', ...(withAutofillRoute ? ['VaultAutofill'] : [])];
  const view = rtl.render(
    ReactRuntime.createElement(
      NavigationContainer,
      { ref: navigation },
      ReactRuntime.createElement(
        Stack.Navigator,
        { screenOptions: { headerShown: false } },
        ReactRuntime.createElement(Stack.Screen, { name: 'Vault', component: VaultScreen }),
        ReactRuntime.createElement(Stack.Screen, { name: 'GuideTopic', component: () => null }),
        ReactRuntime.createElement(Stack.Screen, { name: 'VaultItem', component: () => null }),
        ReactRuntime.createElement(Stack.Screen, { name: 'SyncSharingSettings', component: () => null }),
        ...(withAutofillRoute
          ? [ReactRuntime.createElement(Stack.Screen, { name: 'VaultAutofill', component: VaultAutofillScreen })]
          : []),
      ),
    ),
  );
  const nav = navigation as any;
  const stop = entry.startVaultAutofillEntry({
    isReady: () => nav.isReady(),
    navigate: (name: string, params?: object) => nav.navigate(name, params),
    hasRoute: (name: string) => routes.includes(name),
  });
  /** Android hands the app a request, as the service's event does. */
  const deliver = () => rtl.act(() => entry.openPendingVaultAutofill());
  return { rtl, view, navigation: nav, stop, deliver };
}

const login = (title: string, url: string, username: string, password: string) => ({
  kind: 'login' as const,
  title,
  username,
  password,
  urls: [url],
});

/** A vault with logins in it, saved the way the app saves them, then locked. */
async function vaultWith(vault: VaultModule['phoneVault']) {
  await vault.unlock();
  const instagram = await vault.save(login('Instagram', 'https://www.instagram.com', 'ali', 'insta-pass'));
  const bank = await vault.save(login('Bank', 'https://bank.example', 'ali.bank', 'bank-pass'));
  vault.lock();
  return { instagram, bank };
}

const routeName = (navigation: any): string | undefined => navigation.getCurrentRoute()?.name;

describePro('Vault AutoFill on Android', () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    stop = undefined;
    resetKeychainWrites();
  });

  it('a tapped suggestion fills that login once the vault opens, then leaves', async () => {
    const { android, vault } = installAndroid();
    const { instagram } = await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    const id = android.offer({
      mode: 'fill',
      recordId: instagram,
      site: 'www.instagram.com',
      app: 'com.android.chrome',
      appName: 'Chrome',
      matchIds: [instagram],
    });
    await app.deliver();
    await app.rtl.waitFor(() => expect(android.answers).toEqual([{ id, credential: { username: 'ali', password: 'insta-pass' } }]), {
      timeout: 3000,
    });
    await app.rtl.waitFor(() => expect(routeName(app.navigation)).toBe('Vault'));
  });

  it('Off Grid Vault lists the site’s logins first, searches every login, and fills the one tapped', async () => {
    const { android, vault } = installAndroid();
    const { instagram, bank } = await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    const id = android.offer({ mode: 'pick', site: 'instagram.com', app: 'com.android.chrome', appName: 'Chrome', matchIds: [instagram] });
    await app.deliver();
    const matches = await app.view.findByTestId('vault-autofill-matches', {}, { timeout: 3000 });
    expect(app.rtl.within(matches).getByTestId(`vault-autofill-login-${instagram}`)).toBeTruthy();
    expect(app.rtl.within(app.view.getByTestId('vault-autofill-others')).getByTestId(`vault-autofill-login-${bank}`)).toBeTruthy();

    app.rtl.fireEvent.changeText(app.view.getByTestId('vault-autofill-search'), 'bank');
    expect(app.view.queryByTestId(`vault-autofill-login-${instagram}`)).toBeNull();
    app.rtl.fireEvent.press(app.view.getByTestId(`vault-autofill-login-${bank}`));
    await app.rtl.waitFor(() =>
      expect(android.answers).toEqual([{ id, credential: { username: 'ali.bank', password: 'bank-pass' } }]),
    );
  });

  it('a suggestion for a deleted login says so and offers the list', async () => {
    const { android, vault } = installAndroid();
    const { instagram, bank } = await vaultWith(vault);
    await vault.unlock();
    await vault.remove(instagram);
    const app = openApp();
    stop = app.stop;
    android.offer({ mode: 'fill', recordId: instagram, site: 'instagram.com', app: null, appName: null, matchIds: [instagram] });
    await app.deliver();
    expect(await app.view.findByText('That login is no longer in your Vault. Pick another.', {}, { timeout: 3000 })).toBeTruthy();
    expect(app.view.getByTestId(`vault-autofill-login-${bank}`)).toBeTruthy();
    expect(android.answers).toEqual([]);
  });

  it('leaving without choosing fills nothing', async () => {
    const { android, vault } = installAndroid();
    const { instagram } = await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    const id = android.offer({ mode: 'pick', site: 'instagram.com', app: null, appName: null, matchIds: [instagram] });
    await app.deliver();
    await app.view.findByTestId('vault-autofill-matches', {}, { timeout: 3000 });
    app.rtl.act(() => app.navigation.goBack());
    await app.rtl.waitFor(() => expect(android.answers).toEqual([{ id, credential: null }]));
  });

  it('saves a new login from an app with the app as its website', async () => {
    const { android, vault } = installAndroid();
    await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    const id = android.offer({
      mode: 'save',
      site: null,
      app: 'com.instagram.android',
      appName: 'Instagram',
      matchIds: [],
      username: 'new.user',
      password: 'new-pass',
    });
    await app.deliver();
    const title = await app.view.findByTestId('vault-autofill-title', {}, { timeout: 3000 });
    expect(title.props.value).toBe('Instagram');
    expect(app.view.getByTestId('vault-autofill-url').props.value).toBe('androidapp://com.instagram.android');
    app.rtl.fireEvent.press(app.view.getByTestId('vault-autofill-save'));
    await app.rtl.waitFor(() => expect(android.answers).toEqual([{ id, credential: null }]));
    const saved = vault.entries().find(entry => entry.item.kind === 'login' && entry.item.username === 'new.user');
    expect(saved?.item).toMatchObject({ title: 'Instagram', password: 'new-pass', urls: ['androidapp://com.instagram.android'] });
  });

  it('a new password for a saved account updates only its password', async () => {
    const { android, vault } = installAndroid();
    const { instagram } = await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    android.offer({ mode: 'save', site: 'instagram.com', app: null, appName: null, matchIds: [instagram], username: 'ALI', password: 'changed' });
    await app.deliver();
    expect(await app.view.findByText('Update the password for Instagram?', {}, { timeout: 3000 })).toBeTruthy();
    app.rtl.fireEvent.press(app.view.getByTestId('vault-autofill-save'));
    await app.rtl.waitFor(() => expect(android.answers).toHaveLength(1));
    expect(vault.entry(instagram)?.item).toMatchObject({ title: 'Instagram', username: 'ali', password: 'changed', urls: ['https://www.instagram.com'] });
    expect(vault.entries()).toHaveLength(2);
  });

  it('a login already saved as typed saves nothing; Not now saves nothing', async () => {
    const { android, vault } = installAndroid();
    const { instagram } = await vaultWith(vault);
    const app = openApp();
    stop = app.stop;
    android.offer({ mode: 'save', site: 'instagram.com', app: null, appName: null, matchIds: [instagram], username: 'ali', password: 'insta-pass' });
    await app.deliver();
    await app.view.findByTestId('vault-autofill-already-saved', {}, { timeout: 3000 });
    app.rtl.fireEvent.press(app.view.getByTestId('vault-autofill-done'));
    await app.rtl.waitFor(() => expect(android.answers).toHaveLength(1));

    android.offer({ mode: 'save', site: 'shop.example', app: null, appName: null, matchIds: [], username: 'x', password: 'y' });
    await app.deliver();
    app.rtl.fireEvent.press(await app.view.findByTestId('vault-autofill-not-now', {}, { timeout: 3000 }));
    await app.rtl.waitFor(() => expect(android.answers).toHaveLength(2));
    expect(vault.entries()).toHaveLength(2);
  });

  it('without Pro the request fills nothing and Vault’s guide opens', async () => {
    const { android } = installAndroid();
    const app = openApp(false);
    stop = app.stop;
    const id = android.offer({ mode: 'pick', site: 'instagram.com', app: null, appName: null, matchIds: [] });
    await app.deliver();
    await app.rtl.waitFor(() => expect(routeName(app.navigation)).toBe('GuideTopic'), { timeout: 3000 });
    expect(android.answers).toEqual([{ id, credential: null }]);
  });

  it('Vault offers AutoFill until it is on, then hands over the logins without passwords', async () => {
    const { android, vault, phone } = installAndroid();
    await vaultWith(vault);
    await vault.unlock();
    const app = openApp();
    stop = app.stop;
    const turnOn = await app.view.findByTestId('vault-autofill-turn-on', {}, { timeout: 3000 });
    app.rtl.fireEvent.press(turnOn);
    await app.rtl.waitFor(() => expect(android.requests).toBe(1));

    // The person turns it on in Android's prompt and comes back.
    android.handed.length = 0;
    android.selected = true;
    app.rtl.act(() => phone.emitAppStateChange('active'));
    await app.rtl.waitFor(() => expect(app.view.queryByTestId('vault-autofill-row')).toBeNull());
    await app.rtl.waitFor(() => expect(android.handed).toHaveLength(1));
    expect(android.handed[0].map(item => item.title).sort()).toEqual(['Bank', 'Instagram']);
    expect(JSON.stringify(android.handed)).not.toContain('pass');
  });
});
