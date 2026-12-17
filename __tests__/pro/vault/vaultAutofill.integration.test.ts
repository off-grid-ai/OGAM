/**
 * The phone vault and the phone's password AutoFill.
 *
 * SPEC: where the platform shares the vault with AutoFill (iOS: the App Group and a shared Keychain
 * group), a new vault is made there, with the key's protection unchanged. A vault from before moves
 * there the first time it opens, file and key, and the old key item is removed; if the phone refuses
 * the copy, the old key still opens the vault and nothing is lost. Every change (an edit here, an
 * item from a paired device, a delete) hands the system the live logins' names and websites, never
 * a password, a note or a card. Start over empties that list and removes the vault from both places.
 * Vault turning on (Pro active) lets AutoFill run; turning off stops it. Where nothing is shared
 * (Android, or a build without the module), the vault stays exactly where it was.
 *
 * The real phoneVault and @offgrid/sync's seal. Device boundaries only: the disk (memfs-backed
 * react-native-fs), the Keychain (the stateful deviceKeychain fake, which keys items by service) and
 * the OffgridVaultAutofill native module (records what the system was handed).
 */
jest.mock('react-native-keychain', () => require('../../harness/deviceKeychain').deviceKeychainModule());

import { installNativeBoundary, type FsFake } from '../../harness/nativeBoundary';
import { refuseKeychainWrites, resetKeychainWrites } from '../../harness/deviceKeychain';
import { keychainState, resetKeychain } from '../../harness/keyedRemoteServer';
import { proIsPresent, requirePro } from '../helpers/requirePro';
import type { AutofillLogin } from '../../../src/services/vaultAutofill';

type VaultModule = typeof import('../../../pro/vault/phoneVault');

const describePro = proIsPresent() ? describe : describe.skip;

const LEGACY_SERVICE = 'off-grid-vault-key';
const SHARED = {
  directory: '/group/vault/ai.offgridmobile.dev',
  keyService: 'off-grid-vault-key.ai.offgridmobile.dev',
  keychainAccessGroup: 'group.ai.offgridmobile',
};

interface System {
  /** Every login list the system was handed, in order. */
  handed: AutofillLogin[][];
  enabled: boolean[];
}

/** The native module, as the iOS app exports it. */
function installAutofillModule(): System {
  const system: System = { handed: [], enabled: [] };
  require('react-native').NativeModules.OffgridVaultAutofill = {
    getConstants: () => SHARED,
    replaceLogins: async (logins: AutofillLogin[]) => {
      system.handed.push(JSON.parse(JSON.stringify(logins)));
      return logins.length;
    },
    setEnabled: async (enabled: boolean) => {
      system.enabled.push(enabled);
    },
  };
  return system;
}

function removeAutofillModule(): void {
  delete require('react-native').NativeModules.OffgridVaultAutofill;
}

function installPhone(): { fs: FsFake; vault: VaultModule['phoneVault'] } {
  resetKeychain();
  resetKeychainWrites();
  removeAutofillModule();
  const { fs } = installNativeBoundary({ fs: true });
  const { phoneVault } = requirePro<VaultModule>('@offgrid/pro/vault/phoneVault')!;
  return { fs: fs!, vault: phoneVault };
}

const exists = (fs: FsFake, path: string) => fs.module.exists(path);
const legacyFile = (fs: FsFake) => `${fs.DocumentDirectoryPath}/vault/vault.sealed`;
const SHARED_FILE = `${SHARED.directory}/vault.sealed`;

const login = (title: string, url: string, password = 'hunter2') => ({
  kind: 'login' as const,
  title,
  username: `${title.toLowerCase()}@example.com`,
  password,
  urls: [url],
});

const flush = () => new Promise(resolve => setImmediate(resolve));

describePro('the phone vault and AutoFill', () => {
  afterEach(() => {
    removeAutofillModule();
    resetKeychainWrites();
  });

  it('a new vault is made in the shared place, its key in the shared Keychain group', async () => {
    const { fs, vault } = installPhone();
    installAutofillModule();
    await vault.unlock();

    expect(await exists(fs, SHARED_FILE)).toBe(true);
    expect(await exists(fs, legacyFile(fs))).toBe(false);
    expect(keychainState().items.has(SHARED.keyService)).toBe(true);
    expect(keychainState().items.has(LEGACY_SERVICE)).toBe(false);
    vault.lock();
  });

  it('a vault from before moves to the shared place on its first open, file and key', async () => {
    const { fs, vault } = installPhone();
    await vault.unlock();
    await vault.save(login('Instagram', 'https://instagram.com'));
    vault.lock();
    expect(await exists(fs, legacyFile(fs))).toBe(true);

    installAutofillModule();
    await vault.unlock();

    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Instagram']);
    expect(await exists(fs, SHARED_FILE)).toBe(true);
    expect(await exists(fs, legacyFile(fs))).toBe(false);
    expect(keychainState().items.has(SHARED.keyService)).toBe(true);
    expect(keychainState().items.has(LEGACY_SERVICE)).toBe(false);

    vault.lock();
    await vault.unlock();
    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Instagram']);
    vault.lock();
  });

  it('a phone that refuses the key copy still opens the vault with the old key, and tries again', async () => {
    const { vault } = installPhone();
    await vault.unlock();
    await vault.save(login('Bank', 'https://bank.example'));
    vault.lock();

    installAutofillModule();
    refuseKeychainWrites('The keychain is locked.');
    await vault.unlock();
    expect(vault.status()).toBe('unlocked');
    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Bank']);
    expect(keychainState().items.has(LEGACY_SERVICE)).toBe(true);
    vault.lock();

    refuseKeychainWrites(null);
    await vault.unlock();
    expect(keychainState().items.has(SHARED.keyService)).toBe(true);
    expect(keychainState().items.has(LEGACY_SERVICE)).toBe(false);
    vault.lock();
  });

  it('every change hands the system the logins by name and site, never a secret', async () => {
    const { vault } = installPhone();
    const system = installAutofillModule();
    await vault.unlock();
    await flush();
    expect(system.handed.at(-1)).toEqual([]);

    const id = await vault.save(login('Instagram', 'https://instagram.com/accounts/login', 'pässwörd'));
    await vault.save({ kind: 'note', title: 'Wi-Fi', body: 'secret note' });
    await vault.save({
      kind: 'card', title: 'Visa', cardholder: 'Sam', number: '4111111111111111',
      expMonth: 1, expYear: 2030, cvv: '123',
    });
    await vault.applyFromPeer([
      {
        id: require('@offgrid/sync').newVaultSyncId(),
        modifiedAt: require('@offgrid/sync').vaultSyncTime(Date.now()),
        deleted: false,
        item: login('Mail', 'https://mail.example.com', 'from-desktop'),
      },
    ]);
    await flush();

    const last = system.handed.at(-1)!;
    expect(last.map(l => l.title).sort()).toEqual(['Instagram', 'Mail']);
    expect(last.find(l => l.id === id)).toEqual({
      id,
      title: 'Instagram',
      username: 'instagram@example.com',
      urls: ['https://instagram.com/accounts/login'],
      hasCode: false,
    });
    const everything = JSON.stringify(system.handed);
    expect(everything).not.toMatch(/pässwörd|from-desktop|hunter2|secret note|4111|"123"/);

    await vault.remove(id);
    await flush();
    expect(system.handed.at(-1)!.map(l => l.title)).toEqual(['Mail']);
    vault.lock();
  });

  it('a device-only login is offered like any other on this phone', async () => {
    const { vault } = installPhone();
    const system = installAutofillModule();
    await vault.unlock();
    await vault.save(login('Router', 'http://192.168.1.1'), undefined, { deviceOnly: true });
    await flush();
    expect(system.handed.at(-1)!.map(l => l.title)).toEqual(['Router']);
    vault.lock();
  });

  it('a login saved from Safari waits sealed, and joins the vault when it next opens', async () => {
    const { fs, vault } = installPhone();
    installAutofillModule();
    const { sealVaultSnapshot, createVaultSnapshotKey, newVaultSyncId } = require('@offgrid/sync');
    await vault.unlock();
    const id = await vault.save(login('Bank', 'https://bank.example', 'old'));
    const { modifiedAt } = vault.entry(id)!;
    vault.lock();

    // What the AutoFill extension leaves: one file per save, sealed with the vault's key.
    const key = keychainState().items.get(SHARED.keyService)!.password;
    const leave = (name: string, record: object, sealedWith = key) =>
      fs.module.writeFile(`${SHARED.directory}/inbox/${name}.sealed`, sealVaultSnapshot([record], sealedWith), 'utf8');
    await leave('1', { id: newVaultSyncId(), modifiedAt: modifiedAt + 1000, deleted: false, item: login('Shop', 'https://shop.example', 'pw') });
    await leave('2', { id, modifiedAt: modifiedAt + 1000, deleted: false, item: login('Bank', 'https://bank.example', 'new') });
    // From a vault that was started over: it opens with nothing and is cleared away.
    await leave('3', { id: newVaultSyncId(), modifiedAt, deleted: false, item: login('Lost', 'https://lost.example') }, createVaultSnapshotKey());

    await vault.unlock();
    for (let i = 0; i < 20 && (await fs.module.readDir(`${SHARED.directory}/inbox`)).length > 0; i += 1) await flush();
    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Bank', 'Shop']);
    expect(vault.entry(id)!.item).toMatchObject({ password: 'new' });
    expect(await fs.module.readDir(`${SHARED.directory}/inbox`)).toEqual([]);
    vault.lock();
  });

  it('Start over empties the list and removes the vault from both places', async () => {
    const { fs, vault } = installPhone();
    await vault.unlock();
    await vault.save(login('Old', 'https://old.example'));
    vault.lock();
    const system = installAutofillModule();
    await vault.unlock();
    await vault.save(login('New', 'https://new.example'));
    // A copy left in the old place (a downgrade and upgrade) goes too.
    await fs.module.mkdir(`${fs.DocumentDirectoryPath}/vault`);
    await fs.module.writeFile(legacyFile(fs), 'stale', 'utf8');

    await vault.startOver();

    expect(system.handed.at(-1)).toEqual([]);
    expect(await exists(fs, SHARED_FILE)).toBe(false);
    expect(await exists(fs, legacyFile(fs))).toBe(false);
    expect(keychainState().items.has(SHARED.keyService)).toBe(false);
    expect(vault.status()).toBe('locked');
  });

  it('Vault turning on lets AutoFill run; turning off stops it', async () => {
    const { vault } = installPhone();
    const system = installAutofillModule();
    const stop = vault.start();
    await flush();
    expect(system.enabled).toEqual([true]);
    stop();
    await flush();
    expect(system.enabled).toEqual([true, false]);
  });

  it('where nothing is shared, the vault stays where it was', async () => {
    const { fs, vault } = installPhone();
    await vault.unlock();
    await vault.save(login('Mail', 'https://mail.example.com'));
    vault.lock();
    await vault.unlock();
    expect(await exists(fs, legacyFile(fs))).toBe(true);
    expect(keychainState().items.has(LEGACY_SERVICE)).toBe(true);
    expect(vault.entries().map(entry => entry.item.title)).toEqual(['Mail']);
    vault.lock();
  });
});

describe('what AutoFill may know about a login', () => {
  it('only live logins, each with its id, title, username and sites, reach the system', async () => {
    const system = installAutofillModule();
    const service = require('../../../src/services/vaultAutofill') as typeof import('../../../src/services/vaultAutofill');
    await service.publishAutofillLogins([
      { id: 'a', modifiedAt: 1000, deleted: false, item: login('A', 'a.com', 'secret') },
      { id: 'b', modifiedAt: 1000, deleted: true },
      { id: 'c', modifiedAt: 1000, deleted: false, item: { kind: 'note', title: 'N', body: 'x' } },
      {
        id: 'd', modifiedAt: 1000, deleted: false, deviceOnly: true,
        item: { ...login('D', 'd.com'), totpSecret: 'JBSWY3DPEHPK3PXP', notes: 'n', folder: 'F' },
        },
    ]);
    expect(system.handed.at(-1)).toEqual([
      { id: 'a', title: 'A', username: 'a@example.com', urls: ['a.com'], hasCode: false },
      { id: 'd', title: 'D', username: 'd@example.com', urls: ['d.com'], hasCode: true },
    ]);
    removeAutofillModule();
  });

  it('a phone without the module keeps the vault where it was and loses nothing else', async () => {
    removeAutofillModule();
    const service = require('../../../src/services/vaultAutofill') as typeof import('../../../src/services/vaultAutofill');
    expect(service.vaultAutofillStorage()).toBeNull();
    await expect(service.publishAutofillLogins([])).resolves.toBeUndefined();
    await expect(service.setVaultAutofillEnabled(true)).resolves.toBeUndefined();
    await expect(service.autofillServiceState()).resolves.toEqual({ supported: false, selected: false });
    await expect(service.requestAutofillService()).resolves.toBe(false);
  });

  it('whether Off Grid AI is the phone\'s AutoFill comes from the phone; selected needs support', async () => {
    const service = require('../../../src/services/vaultAutofill') as typeof import('../../../src/services/vaultAutofill');
    let state = { supported: true, selected: false };
    require('react-native').NativeModules.OffgridVaultAutofill = {
      getServiceState: async () => state,
      requestService: async () => true,
    };
    await expect(service.autofillServiceState()).resolves.toEqual({ supported: true, selected: false });
    state = { supported: false, selected: true };
    await expect(service.autofillServiceState()).resolves.toEqual({ supported: false, selected: false });
    await expect(service.requestAutofillService()).resolves.toBe(true);
    removeAutofillModule();
  });

  it('a module that fails is quiet: the vault never waits on AutoFill', async () => {
    require('react-native').NativeModules.OffgridVaultAutofill = {
      getConstants: () => ({ directory: '/x' }),
      replaceLogins: async () => {
        throw new Error('identity store unavailable');
      },
      setEnabled: () => {
        throw new Error('boom');
      },
      getServiceState: async () => {
        throw new Error('no autofill');
      },
      requestService: async () => {
        throw new Error('no settings');
      },
    };
    const service = require('../../../src/services/vaultAutofill') as typeof import('../../../src/services/vaultAutofill');
    expect(service.vaultAutofillStorage()).toBeNull();
    await expect(service.publishAutofillLogins([])).resolves.toBeUndefined();
    await expect(service.setVaultAutofillEnabled(false)).resolves.toBeUndefined();
    await expect(service.autofillServiceState()).resolves.toEqual({ supported: false, selected: false });
    await expect(service.requestAutofillService()).resolves.toBe(false);
    removeAutofillModule();
  });
});
