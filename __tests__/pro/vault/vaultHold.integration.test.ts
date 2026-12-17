/**
 * How long one unlock lasts on the phone.
 *
 * SPEC: after the person unlocks once, opening the vault again does not ask for 7 days: not after the
 * app goes to the background, and not after it is closed and started again. After 7 days it asks.
 * Lock, sign-out and Start over end it at once. A shorter choice counts from the same unlock, and
 * "Every time I leave the app" keeps nothing and locks in the background. A vault password or recovery
 * change on a paired device ends an unlock from before it, once. The kept key is a second item for this
 * device only, gone as soon as the unlock ends, and never in plain storage.
 *
 * The real phoneVault and @offgrid/sync's rules. Device boundaries only: the disk, the Keychain (its
 * asking for a face or passcode is the vault's own item being read), AppState and the clock.
 */
jest.mock('react-native-keychain', () => require('../../harness/deviceKeychain').deviceKeychainModule());

import { installNativeBoundary } from '../../harness/nativeBoundary';
import { resetKeychainWrites } from '../../harness/deviceKeychain';
import { keychainState, resetKeychain } from '../../harness/keyedRemoteServer';
import { proIsPresent, requirePro } from '../helpers/requirePro';

type VaultModule = typeof import('../../../pro/vault/phoneVault');

const describePro = proIsPresent() ? describe : describe.skip;
const KEY = 'off-grid-vault-key';
const HELD = `${KEY}-hold`;
const DAY = 24 * 60 * 60 * 1000;
const settle = () => new Promise(resolve => setImmediate(resolve));

function installPhone() {
  resetKeychain();
  resetKeychainWrites();
  const phone = installNativeBoundary({ fs: true });
  const { phoneVault } = requirePro<VaultModule>('@offgrid/pro/vault/phoneVault')!;
  return { phone, vault: phoneVault };
}

/** From here, reading the vault's own key means asking the person, who says no. */
const refuseToAsk = () => keychainState().unreadable.add(KEY);
const allowAsking = () => keychainState().unreadable.delete(KEY);
const keptKey = () => keychainState().items.get(HELD);

/** The app closed and started again: new code over the same disk, Keychain and settings. */
async function restarted(): Promise<VaultModule['phoneVault']> {
  let next: VaultModule['phoneVault'];
  const same = ['react-native', 'react-native-fs', '@react-native-async-storage/async-storage'].map(
    name => [name, require(name)] as const,
  );
  jest.isolateModules(() => {
    for (const [name, real] of same) jest.doMock(name, () => real);
    next = requirePro<VaultModule>('@offgrid/pro/vault/phoneVault')!.phoneVault;
  });
  return next!;
}

describePro('one unlock on the phone', () => {
  let now: jest.SpyInstance<number, []>;
  let clock = 0;
  beforeEach(() => {
    clock = Date.UTC(2026, 11, 17, 9);
    now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => now.mockRestore());

  it('is enough for 7 days, in the background and after a restart, then asks', async () => {
    const { phone, vault } = installPhone();
    const signOut = vault.start();
    await vault.unlock();
    await vault.save({ kind: 'note', title: 'Kept', body: 'x' });
    refuseToAsk();

    phone.emitAppStateChange('background');
    phone.emitAppStateChange('active');
    expect(vault.status()).toBe('unlocked');
    expect(vault.hold()).toEqual({ days: 7, endsAt: clock + 7 * DAY });

    clock += 6 * DAY;
    const after = await restarted();
    await after.unlock();
    expect(after.entries().map(entry => entry.item.title)).toEqual(['Kept']);
    // Opening it again did not start the 7 days over.
    expect(after.hold().endsAt).toBe(clock + DAY);

    clock += DAY;
    const later = await restarted();
    await expect(later.unlock()).rejects.toThrow();
    expect(later.status()).toBe('locked');
    expect(keptKey()).toBeUndefined();
    signOut();
  });

  it('closes an open vault when the days run out', async () => {
    const { phone, vault } = installPhone();
    const signOut = vault.start();
    await vault.unlock();
    clock += 7 * DAY;
    phone.emitAppStateChange('active');
    expect(vault.status()).toBe('locked');
    signOut();
  });

  it('ends at once on Lock, on sign-out and on Start over', async () => {
    const { vault } = installPhone();
    const signOut = vault.start();
    for (const end of [() => vault.lock(), signOut, () => vault.startOver()]) {
      allowAsking();
      await vault.unlock();
      await settle();
      expect(keptKey()).toBeDefined();
      await end();
      await settle();
      expect(keptKey()).toBeUndefined();
      refuseToAsk();
      await expect(vault.unlock()).rejects.toThrow();
    }
  });

  it('a shorter choice counts from the same unlock', async () => {
    const { vault } = installPhone();
    await vault.unlock();
    clock += 2 * DAY;
    await vault.setHoldDays(3);
    expect(vault.hold()).toEqual({ days: 3, endsAt: clock + DAY });
    await vault.setHoldDays(1);
    expect(vault.status()).toBe('locked');
    await settle();
    expect(keptKey()).toBeUndefined();
  });

  it('"Every time I leave the app" keeps nothing and locks in the background', async () => {
    const { phone, vault } = installPhone();
    const signOut = vault.start();
    await vault.unlock();
    await vault.setHoldDays(0);
    expect(keptKey()).toBeUndefined();
    expect(vault.status()).toBe('unlocked');
    phone.emitAppStateChange('background');
    expect(vault.status()).toBe('locked');
    signOut();
  });

  it('a password or recovery change on a paired device ends an unlock from before it, once', async () => {
    const { vault } = installPhone();
    await vault.unlock();
    clock += 1000;
    await vault.endHolds(clock);
    expect(vault.status()).toBe('locked');
    expect(vault.holdsEndedAt()).toBe(clock);
    await settle();
    expect(keptKey()).toBeUndefined();

    clock += 1000;
    await vault.unlock();
    // The same change, told again by another device.
    await vault.endHolds(clock - 1000);
    expect(vault.status()).toBe('unlocked');
  });

  it('the kept key is never in plain storage', async () => {
    const { vault } = installPhone();
    await vault.unlock();
    await vault.setHoldDays(3);
    const storage = require('@react-native-async-storage/async-storage');
    const stored = await storage.getItem('off-grid-vault-hold');
    const key = keychainState().items.get(KEY)!.password;
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(key);
    expect(keptKey()!.password).toContain(key);
  });
});
