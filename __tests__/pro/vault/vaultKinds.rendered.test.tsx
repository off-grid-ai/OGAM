/**
 * Every kind of item, and the vault's tools, on the phone.
 *
 * SPEC: Add to Vault offers every kind the desktop keeps. Each is made, shown with its secret hidden,
 * and edited here: logins with several websites, cards, notes, addresses, authenticators, API keys and
 * small files. A bad expiry date or setup key is refused with what to do, and nothing is saved. The
 * list is filtered by kind. A setup link fills an authenticator's service and account. The generator
 * makes a new password each time, from the characters chosen, copies it, fills a login, or starts a new
 * one. The security check lists weak and reused passwords, and follows a fix. A CSV export adds what is
 * new, says what was already here, and its copy is deleted. A file too large for the vault is refused.
 *
 * The real screens in a real navigator over the real vault. Device boundaries only: the disk, the
 * Keychain, the clipboard module and the system's file picker.
 */
jest.unmock('@react-navigation/native');
jest.mock('react-native-keychain', () => require('../../harness/deviceKeychain').deviceKeychainModule());

import type React from 'react';
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';
import { resetKeychainWrites } from '../../harness/deviceKeychain';
import { resetKeychain } from '../../harness/keyedRemoteServer';
import { proIsPresent, requirePro } from '../helpers/requirePro';

type VaultModule = typeof import('../../../pro/vault/phoneVault');

const describePro = proIsPresent() ? describe : describe.skip;
const SETUP = 'otpauth://totp/GitHub:sam%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub';

/** A copied secret is cleared from the clipboard 30 seconds later: never after its test. */
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

async function openVault() {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick', 'performance', 'Date'], advanceTimers: true });
  resetKeychain();
  resetKeychainWrites();
  const { fs } = installNativeBoundary({ fs: true });
  const clipboard: string[] = [];
  const RN = require('react-native');
  RN.NativeModules.SyncClipboardModule = {
    writeText: (text: string) => clipboard.push(text),
    setEnabled: () => undefined,
    addListener: () => undefined,
    removeListeners: () => undefined,
  };
  const { phoneVault: vault } = requirePro<VaultModule>('@offgrid/pro/vault/phoneVault')!;
  const rtl = requireRTL();
  const ReactRuntime = require('react') as typeof React;
  const { NavigationContainer, createNavigationContainerRef } = require('@react-navigation/native');
  const { createNativeStackNavigator } = require('@react-navigation/native-stack');
  const screens: Array<[string, React.ComponentType]> = [
    ['Vault', requirePro<any>('@offgrid/pro/vault/ui/VaultScreen').VaultScreen],
    ['VaultItem', requirePro<any>('@offgrid/pro/vault/ui/VaultItemScreen').VaultItemScreen],
    ['VaultGenerator', requirePro<any>('@offgrid/pro/vault/ui/VaultGeneratorScreen').VaultGeneratorScreen],
    ['VaultTools', requirePro<any>('@offgrid/pro/vault/ui/VaultToolsScreen').VaultToolsScreen],
  ];
  const navigation = createNavigationContainerRef() as any;
  const Stack = createNativeStackNavigator();
  const view = rtl.render(
    ReactRuntime.createElement(
      NavigationContainer,
      { ref: navigation },
      ReactRuntime.createElement(
        Stack.Navigator,
        { screenOptions: { headerShown: false } },
        ...screens.map(([name, component]) => ReactRuntime.createElement(Stack.Screen, { key: name, name, component })),
      ),
    ),
  );
  await view.findByTestId('vault-empty-new');
  const go = (name: string, params?: object) => rtl.act(() => navigation.navigate(name, params));
  const fill = (fields: Record<string, string>) => {
    for (const [field, value] of Object.entries(fields)) {
      rtl.fireEvent.changeText(view.getByTestId(`vault-edit-${field}`), value);
    }
  };
  const press = (id: string) => rtl.fireEvent.press(view.getByTestId(id));
  const saved = async () => {
    press('vault-item-save');
    await rtl.waitFor(() => expect(view.queryByTestId('vault-item-save')).toBeNull());
    return vault.entry(navigation.getCurrentRoute().params.id)!.item;
  };
  return { rtl, view, navigation, vault, fs: fs!, clipboard, go, fill, press, saved };
}

/** The person picks this file, which the system copied for the app. */
async function pickNext(fs: any, name: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') {
  const path = `${fs.DocumentDirectoryPath}/${name}`;
  await fs.module.writeFile(path, content, encoding);
  const picker = require('@react-native-documents/picker');
  picker.pick.mockResolvedValueOnce([{ uri: `content://documents/${name}`, name }]);
  picker.keepLocalCopy = async () => [{ status: 'success', localUri: `file://${path}` }];
  return path;
}

describePro('every kind of vault item on the phone', () => {
  it('Add to Vault offers every kind, and each is made with its own fields', async () => {
    const app = await openVault();
    const { vault, view, go, fill, saved } = app;
    const made = async (kind: string, fields: Record<string, string>) => {
      go('VaultItem', { mode: 'new', kind });
      await view.findByTestId('vault-item-save');
      fill(fields);
      const item = await saved();
      go('Vault');
      return item;
    };
    expect(
      await made('card', { number: '4111111111111111', expiry: '1231', cardholder: 'Sam Demo', cvv: '123', pin: '4321', notes: 'Joint' }),
    ).toMatchObject({
      kind: 'card', title: 'Visa •••• 1111', brand: 'Visa', number: '4111111111111111', expMonth: 12, expYear: 2031, cvv: '123', pin: '4321', notes: 'Joint',
    });
    expect(await made('key', { title: 'Weather', username: 'production', secret: 'demo-key-1' })).toEqual({
      kind: 'key', title: 'Weather', username: 'production', secret: 'demo-key-1', notes: '',
    });
    expect(await made('identity', { fullName: 'Sam Demo', city: 'Pune', folder: 'Home' })).toMatchObject({
      kind: 'identity', title: 'Sam Demo', city: 'Pune', folder: 'Home',
    });
    expect(await made('note', { body: 'Router code 1234' })).toEqual({ kind: 'note', title: 'Router code 1234', body: 'Router code 1234' });
    // A pasted setup link says which service and account it is for.
    expect(await made('authenticator', { totp: SETUP })).toMatchObject({
      kind: 'authenticator', title: 'GitHub', issuer: 'GitHub', account: 'sam@example.com', totpSecret: SETUP,
    });
    expect(vault.entries()).toHaveLength(5);

    app.press('vault-new');
    for (const kind of ['login', 'card', 'note', 'identity', 'authenticator', 'key', 'file']) {
      expect(await view.findByTestId(`vault-new-${kind}`)).toBeTruthy();
    }
  });

  it('an edit changes what was typed and keeps the rest; a bad date or setup key is refused', async () => {
    const { vault, view, rtl, go, fill, press, saved } = await openVault();
    const id = await rtl.act(() =>
      vault.save({ kind: 'card', title: 'Work card', folder: 'Work', favorite: true, cardholder: 'Sam Demo', number: '5555555555554444', expMonth: 1, expYear: 2030, cvv: '999', brand: 'Mastercard', pin: '11', notes: 'Trips' }),
    );
    go('VaultItem', { id });
    press('vault-item-edit');
    fill({ expiry: '1330' });
    press('vault-item-save');
    expect(await view.findByText(/expiry date as month and year/)).toBeTruthy();
    expect(vault.entry(id)!.item).toMatchObject({ expMonth: 1 });
    fill({ expiry: '0933' });
    expect(await saved()).toEqual({
      kind: 'card', title: 'Work card', folder: 'Work', favorite: true, cardholder: 'Sam Demo', number: '5555555555554444', expMonth: 9, expYear: 2033, cvv: '999', brand: 'Mastercard', pin: '11', notes: 'Trips',
    });

    go('Vault');
    go('VaultItem', { mode: 'new', kind: 'authenticator' });
    fill({ totp: 'not a key!' });
    press('vault-item-save');
    expect(await view.findByText(/setup key cannot be read/)).toBeTruthy();
    expect(vault.entries()).toHaveLength(1);
  });

  it('a login keeps several websites, and is marked favorite', async () => {
    const { vault, view, rtl, go, fill, press, saved, navigation } = await openVault();
    go('VaultItem', { mode: 'new', kind: 'login' });
    fill({ title: 'Mail', password: 'pw', url: 'https://a.example' });
    press('vault-edit-add-url');
    fill({ url1: 'https://b.example' });
    expect(await saved()).toMatchObject({ urls: ['https://a.example', 'https://b.example'] });
    press('vault-item-favorite');
    await rtl.waitFor(() => expect(vault.entry(navigation.getCurrentRoute().params.id)!.item.favorite).toBe(true));
    expect(view.getByLabelText('Remove from favorites')).toBeTruthy();
  });

  it('an API key and its filter: the list shows one kind at a time, the secret stays hidden', async () => {
    const { vault, view, rtl, press, clipboard } = await openVault();
    await rtl.act(async () => {
      await vault.save({ kind: 'key', title: 'Weather', username: 'production', secret: 'demo-key-1' });
      await vault.save({ kind: 'login', title: 'Mail', username: 'sam', password: 'pw', urls: [] });
    });
    const listed = () => view.queryAllByTestId(/^vault-item-\d+$/).map((row: any) => row.props.accessibilityLabel);
    await rtl.waitFor(() => expect(listed()).toEqual(['Mail', 'Weather']));
    expect(view.queryByTestId('vault-filter-card')).toBeNull();
    press('vault-filter-key');
    expect(listed()).toEqual(['Weather']);
    press('vault-item-0');
    await view.findByLabelText('Show key or token');
    expect(view.queryByText('demo-key-1')).toBeNull();
    rtl.fireEvent.press(view.getByLabelText('Copy key or token'));
    expect(clipboard).toEqual(['demo-key-1']);
  });

  it('a small file is kept in the vault and its copy deleted; a large one is refused', async () => {
    const { vault, view, rtl, go, press, saved, fs } = await openVault();
    go('VaultItem', { mode: 'new', kind: 'file' });
    const big = await pickNext(fs, 'big.bin', 'x'.repeat(800 * 1024));
    press('vault-file-pick');
    expect(await view.findByText(/keeps files up to 716 KB/)).toBeTruthy();
    expect(await fs.module.exists(big)).toBe(false);

    const path = await pickNext(fs, 'codes.txt', 'demo codes');
    press('vault-file-pick');
    await view.findByText('codes.txt');
    expect(await saved()).toEqual({ kind: 'file', title: 'codes.txt', fileName: 'codes.txt', data: Buffer.from('demo codes').toString('base64') });
    expect(await fs.module.exists(path)).toBe(false);
    expect(view.getByLabelText('Save file')).toBeTruthy();
    await rtl.waitFor(() => expect(vault.entries()).toHaveLength(1));
  });
});

describePro('the vault tools on the phone', () => {
  it('the generator makes, copies and saves a password as a login', async () => {
    const { view, rtl, go, press, clipboard, saved } = await openVault();
    go('VaultGenerator');
    const shown = async (): Promise<string> => (await view.findByTestId('vault-generated')).props.children;
    const first = await shown();
    expect(first).toHaveLength(20);
    press('vault-generator-new');
    expect(await shown()).not.toBe(first);

    const turnOff = (key: string) => rtl.fireEvent(view.getByTestId(`vault-generator-${key}`), 'valueChange', false);
    for (const key of ['upper', 'lower', 'symbols']) turnOff(key);
    expect(await shown()).toMatch(/^\d{20}$/);
    // The last kind of character stays on: there would be nothing to build from.
    turnOff('digits');
    expect(await shown()).toMatch(/^\d{20}$/);

    const password = await shown();
    press('vault-generator-copy');
    expect(clipboard).toEqual([password]);
    press('vault-generator-save');
    await view.findByTestId('vault-edit-title');
    expect(view.getByTestId('vault-edit-password').props.value).toBe(password);
    expect(await saved()).toMatchObject({ kind: 'login', password });
  });

  it('a generated password fills the login being edited', async () => {
    const { view, go, press, saved } = await openVault();
    go('VaultItem', { mode: 'new', kind: 'login' });
    press('vault-edit-generate');
    const password = (await view.findByTestId('vault-generated')).props.children;
    press('vault-generator-use');
    expect(view.getByTestId('vault-edit-password').props.value).toBe(password);
    expect(await saved()).toMatchObject({ password });
  });

  it('the security check lists weak and reused passwords, and follows a fix', async () => {
    const { vault, view, rtl, go, press } = await openVault();
    const login = (title: string, password: string) => ({ kind: 'login' as const, title, username: 'sam', password, urls: [] });
    const ids = await rtl.act(async () => [
      await vault.save(login('One', 'hunter2')),
      await vault.save(login('Two', 'hunter2')),
      await vault.save(login('Fine', 'q7!Vd93kLx-Rw02mZp5s')),
    ]);
    go('VaultTools');
    press('vault-check');
    expect(await view.findByText(/Weak \(2\)/)).toBeTruthy();
    expect(view.getByText(/Used more than once \(2\)/)).toBeTruthy();
    await rtl.act(() => vault.save(login('Two', 'Tz8#pQ1vNc44yHs-6bWe'), ids[1]));
    expect(await view.findByText(/Weak \(1\)/)).toBeTruthy();
    expect(view.queryByText(/Used more than once/)).toBeNull();
  });

  it('a CSV export adds what is new, says what was here, and its copy is deleted', async () => {
    const { vault, view, rtl, go, press, fs } = await openVault();
    const csv = 'name,url,username,password,note\nShop,https://shop.example,sam,pw-1,\nMail,https://mail.example,sam,pw-2,\n';
    go('VaultTools');
    const path = await pickNext(fs, 'export.csv', csv);
    press('vault-import-csv');
    expect((await view.findByTestId('vault-import-result')).props.children).toContain('2 items added.');
    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Mail', 'Shop']);
    expect(await fs.module.exists(path)).toBe(false);

    await pickNext(fs, 'export.csv', csv);
    press('vault-import-csv');
    await rtl.waitFor(() =>
      expect(view.getByTestId('vault-import-result').props.children).toContain('0 items added. 2 already here.'),
    );
    await pickNext(fs, 'photo.csv', 'not a password export');
    press('vault-import-csv');
    await rtl.waitFor(() => expect(view.getByTestId('vault-import-result').props.children).toContain('not a password export'));
    expect(vault.entries()).toHaveLength(2);
  });

  it('Vault settings shows how long the vault stays open, changes it, and locks now', async () => {
    const { vault, view, rtl, go, press } = await openVault();
    go('VaultTools');
    expect(view.getByTestId('vault-hold').props.accessibilityLabel).toContain('7 days');
    press('vault-hold');
    press('vault-hold-1');
    await rtl.waitFor(() => expect(vault.hold().days).toBe(1));
    press('vault-lock-now');
    await rtl.waitFor(() => expect(vault.status()).toBe('locked'));
  });
});
