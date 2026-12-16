/**
 * Vault share links on the phone, as the person uses them.
 *
 * SPEC: an item's Share makes a link that opens once, with a passphrase by default for a login, and
 * the link and passphrase show to send. The link appears under Shared links with Take back. Opening
 * a link asks first, then asks for the passphrase, says when it is wrong, and shows the item without
 * its secret; Save to Vault adds it as a new item and replaces nothing. A link used once is gone for
 * anyone else; one taken back is gone too.
 *
 * The real Vault screens in a real navigator over the real phoneVault and @offgrid/sync's client.
 * Device boundaries only: the disk, the Keychain, the clipboard and the network (a contract-faithful
 * fake of the getoffgridai.co relay, which records what it was sent).
 */
jest.unmock('@react-navigation/native');
jest.mock('react-native-keychain', () => require('../../harness/deviceKeychain').deviceKeychainModule());

import type React from 'react';
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';
import { resetKeychainWrites } from '../../harness/deviceKeychain';
import { resetKeychain } from '../../harness/keyedRemoteServer';
import { proIsPresent, requirePro } from '../helpers/requirePro';

const describePro = proIsPresent() ? describe : describe.skip;

type Relay = { bodies: string[]; size: () => number };

/** The relay's contract at the network edge: store, open once, take back. */
function installRelay(): Relay {
  const store = new Map<string, { envelope: string; revoke: string }>();
  const bodies: string[] = [];
  let n = 0;
  const reply = (status: number, body?: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://getoffgridai.co', '');
    if (init.body) bodies.push(String(init.body));
    if (path === '/api/share/' && init.method === 'POST') {
      const { envelope, days } = JSON.parse(String(init.body));
      const id = `phone${String(n++).padStart(17, '0')}`;
      store.set(id, { envelope, revoke: `token-${id}` });
      return reply(201, { id, revokeToken: `token-${id}`, expiresAt: Date.now() + days * 86_400_000 });
    }
    const id = path.match(/^\/api\/share\/([^/]+)\/$/)?.[1] ?? '';
    const held = store.get(id);
    if (!held) return reply(404, { error: 'gone' });
    if (init.method === 'POST') {
      store.delete(id);
      return reply(200, { envelope: held.envelope });
    }
    if (init.method === 'DELETE' && (init.headers as Record<string, string>)['x-revoke-token'] === held.revoke) {
      store.delete(id);
      return reply(204);
    }
    return reply(404, { error: 'gone' });
  });
  return { bodies, size: () => store.size };
}

function openApp() {
  const rtl = requireRTL();
  const ReactRuntime = require('react') as typeof React;
  const { NavigationContainer, createNavigationContainerRef } = require('@react-navigation/native');
  const { createNativeStackNavigator } = require('@react-navigation/native-stack');
  const { VaultScreen } = requirePro<any>('@offgrid/pro/vault/ui/VaultScreen')!;
  const { VaultItemScreen } = requirePro<any>('@offgrid/pro/vault/ui/VaultItemScreen')!;
  const { VaultShareScreen, VaultSharesScreen } = requirePro<any>('@offgrid/pro/vault/ui/VaultShareScreens')!;
  const navigation = createNavigationContainerRef();
  const Stack = createNativeStackNavigator();
  const view = rtl.render(
    ReactRuntime.createElement(
      NavigationContainer,
      { ref: navigation },
      ReactRuntime.createElement(
        Stack.Navigator,
        { screenOptions: { headerShown: false } },
        ReactRuntime.createElement(Stack.Screen, { name: 'Vault', component: VaultScreen }),
        ReactRuntime.createElement(Stack.Screen, { name: 'VaultItem', component: VaultItemScreen }),
        ReactRuntime.createElement(Stack.Screen, { name: 'VaultShare', component: VaultShareScreen }),
        ReactRuntime.createElement(Stack.Screen, { name: 'VaultShares', component: VaultSharesScreen }),
        ReactRuntime.createElement(Stack.Screen, { name: 'SyncSharingSettings', component: () => null }),
      ),
    ),
  );
  return { rtl, view, navigation: navigation as any };
}

describePro('Vault share links on the phone', () => {
  let relay: Relay;
  let vault: any;

  beforeEach(async () => {
    jest.resetModules();
    resetKeychain();
    resetKeychainWrites();
    installNativeBoundary({ fs: true });
    require('react-native').NativeModules.SyncClipboardModule = {
      writeText: () => undefined,
      setEnabled: () => undefined,
      addListener: () => undefined,
      removeListeners: () => undefined,
    };
    relay = installRelay();
    vault = requirePro<any>('@offgrid/pro/vault/phoneVault')!.phoneVault;
    await vault.unlock();
  });

  it('shares a login with a passphrase; the recipient saves it as a new item; the link is then gone', async () => {
    const id = await vault.save({
      kind: 'login',
      title: '[test] example.com',
      urls: ['https://example.com'],
      username: 'test-user',
      password: 'test-password-not-real',
    });
    const { rtl, view, navigation } = openApp();
    await rtl.act(async () => navigation.navigate('VaultItem', { id }));
    rtl.fireEvent.press(await view.findByTestId('vault-item-share'));
    await view.findByTestId('vault-share-screen');
    const passphrase = view.getByTestId('vault-share-passphrase').props.value as string;
    expect(passphrase).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    rtl.fireEvent.press(view.getByTestId('vault-share-create'));
    const link = String((await view.findByTestId('vault-share-link')).props.children);
    expect(link).toMatch(/^https:\/\/getoffgridai\.co\/s\/[A-Za-z0-9_-]{22}\/#[A-Za-z0-9_-]{43}$/);
    expect(relay.bodies.join()).not.toContain('test-password-not-real');
    expect(relay.bodies.join()).not.toContain(link.split('#')[1]);

    await rtl.act(async () => navigation.navigate('VaultShares', { link }));
    await view.findByTestId('vault-shares-screen');
    expect(view.getAllByTestId('vault-share-sent-row')).toHaveLength(1);
    rtl.fireEvent.press(view.getByTestId('vault-share-open'));
    rtl.fireEvent.changeText(await view.findByTestId('vault-share-unlock-passphrase'), 'wrong-pass');
    rtl.fireEvent.press(view.getByTestId('vault-share-unlock'));
    await view.findByText(/does not open it/);
    rtl.fireEvent.changeText(view.getByTestId('vault-share-unlock-passphrase'), passphrase);
    rtl.fireEvent.press(view.getByTestId('vault-share-unlock'));
    const preview = await view.findByTestId('vault-share-preview');
    expect(rtl.within(preview).getByText('[test] example.com')).toBeTruthy();
    expect(rtl.within(preview).queryByText(/test-password-not-real/)).toBeNull();
    rtl.fireEvent.press(view.getByTestId('vault-share-save'));
    await view.findByText(/is in your Vault/);

    const copies = vault.entries().filter((e: any) => e.item.title === '[test] example.com');
    expect(copies).toHaveLength(2);
    expect(copies.every((e: any) => e.item.password === 'test-password-not-real')).toBe(true);
    expect(vault.entry(id).item.password).toBe('test-password-not-real');

    // Opened once: the same link is gone now.
    await rtl.act(async () => navigation.navigate('VaultShares', { link: `${link}` }));
    rtl.fireEvent.press(view.getByText('Open another'));
    rtl.fireEvent.changeText(view.getByTestId('vault-share-paste'), link);
    rtl.fireEvent.press(view.getByText('Open'));
    rtl.fireEvent.press(await view.findByTestId('vault-share-open'));
    await view.findByText(/already opened, taken back, or has expired/);
    // A used-up link offers no pointless retry: the paste box is back.
    expect(view.queryByTestId('vault-share-open')).toBeNull();
    expect(view.getByTestId('vault-share-paste')).toBeTruthy();
  });

  it('a link taken back before it is opened is gone, and leaves the list', async () => {
    const id = await vault.save({ kind: 'note', title: '[test] wifi', body: 'test-network / not-real' });
    const { rtl, view, navigation } = openApp();
    await rtl.act(async () => navigation.navigate('VaultShare', { id }));
    // A note goes without a passphrase by default.
    expect(await view.findByTestId('vault-share-create')).toBeTruthy();
    expect(view.queryByTestId('vault-share-passphrase')).toBeNull();
    rtl.fireEvent.press(view.getByTestId('vault-share-days-1'));
    rtl.fireEvent.press(view.getByTestId('vault-share-create'));
    const link = String((await view.findByTestId('vault-share-link')).props.children);
    await rtl.act(async () => navigation.navigate('VaultShares'));
    rtl.fireEvent.press(await view.findByTestId('vault-share-revoke'));
    await rtl.waitFor(() => expect(view.queryByTestId('vault-share-sent-row')).toBeNull());
    expect(relay.size()).toBe(0);
    rtl.fireEvent.changeText(view.getByTestId('vault-share-paste'), link);
    rtl.fireEvent.press(view.getByText('Open'));
    rtl.fireEvent.press(await view.findByTestId('vault-share-open'));
    await view.findByText(/already opened, taken back, or has expired/);

    // A new link starts clean: the last link's error does not sit under the next one.
    rtl.fireEvent.changeText(view.getByTestId('vault-share-paste'), 'https://example.com/not-a-share');
    expect(view.queryByText(/already opened, taken back, or has expired/)).toBeNull();
    rtl.fireEvent.press(view.getByText('Open'));
    rtl.fireEvent.press(await view.findByTestId('vault-share-open'));
    await view.findByText(/not an Off Grid AI share link/);
    rtl.fireEvent.changeText(view.getByTestId('vault-share-paste'), link);
    rtl.fireEvent.press(view.getByText('Open'));
    expect(await view.findByTestId('vault-share-open')).toBeTruthy();
    expect(view.queryByText(/not an Off Grid AI share link/)).toBeNull();
  });
});
