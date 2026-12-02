/**
 * The Pro licence across an uninstall on Android (hand test 2 Dec 2026: a reinstall came back free and
 * the key had to be typed again). The Keychain is wiped by the uninstall; Block Store is not.
 */
describe('the Pro licence after a reinstall on Android', () => {
  const COPY_KEY = 'ai.offgrid.pro-license';
  const SERVICE = 'off-grid-pro-license';
  const licence = {
    isPro: true,
    key: 'TEST-KEY',
    entitlementId: 'lic-1',
    expiry: null,
    maxMachines: 3,
    tier: 'lifetime' as const,
    verifiedAt: 1,
  };

  let keychain: Map<string, string>;
  let blockStore: Map<string, string>;

  /** A fresh app process: what the Keychain and Block Store hold carries over as the test sets it. */
  const launch = () => {
    jest.resetModules();
    jest.doMock('react-native-keychain', () => ({
      getGenericPassword: async ({ service }: { service: string }) =>
        keychain.has(service)
          ? { username: 'license', password: keychain.get(service) }
          : false,
      setGenericPassword: async (
        _user: string,
        password: string,
        { service }: { service: string },
      ) => {
        keychain.set(service, password);
        return true;
      },
      resetGenericPassword: async ({ service }: { service: string }) =>
        keychain.delete(service),
      ACCESSIBLE: { AFTER_FIRST_UNLOCK: 'AfterFirstUnlock' },
    }));
    const rn = require('react-native');
    rn.Platform.OS = 'android';
    rn.NativeModules.ReinstallStore = {
      get: async (key: string) => blockStore.get(key) ?? null,
      set: async (key: string, value: string) => {
        blockStore.set(key, value);
        return true;
      },
      remove: async (key: string) => blockStore.delete(key),
    };
    return require('../../../pro/licensing/mobileEntitlementCredentialStore')
      .mobileEntitlementCredentialStore;
  };

  beforeEach(() => {
    keychain = new Map();
    blockStore = new Map();
  });

  it('comes back without typing the key again', async () => {
    await launch().write(licence);
    keychain.clear(); // uninstall

    const store = launch();

    expect(await store.read()).toEqual(licence);
    expect(keychain.has(SERVICE)).toBe(true);
  });

  it('stays removed when the user removed it before reinstalling', async () => {
    const store = launch();
    await store.write(licence);
    await store.clear();
    keychain.clear(); // uninstall

    expect((await launch().read()).isPro).toBe(false);
    expect(blockStore.has(COPY_KEY)).toBe(false);
  });
});
