/**
 * Over-the-air JS updates through the real service. Faked only at the boundaries: hot-updater
 * (its server and native loader) as an OtaClient, and the AppUpdate native module that says who
 * installed the app.
 */
import { NativeModules, Platform } from 'react-native';

const setOS = (os: 'android' | 'ios') => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

function client(update: null | { downloads: boolean } | Error) {
  const calls: unknown[] = [];
  return {
    calls,
    checkForUpdate: jest.fn(async (options: unknown) => {
      calls.push(options);
      if (update instanceof Error) throw update;
      return update && { updateBundle: async () => update.downloads };
    }),
  };
}

function installedBy(installer: string | null) {
  NativeModules.AppUpdate = {
    getInfo: async () => ({ packageName: 'ai.offgridmobile', versionCode: 131, installer, canRequestInstalls: true }),
  };
}

let ota: typeof import('../../../src/services/otaUpdates/otaUpdates');
beforeEach(() => {
  jest.resetModules();
  setOS('android');
  ota = require('../../../src/services/otaUpdates/otaUpdates');
});
afterEach(() => {
  delete NativeModules.AppUpdate;
});

it('a newer bundle for this binary downloads and waits for the next launch, matched by native fingerprint', async () => {
  const c = client({ downloads: true });
  expect(await ota.checkOtaUpdate(c)).toBe('staged');
  expect(c.calls).toEqual([{ updateStrategy: 'fingerprint' }]);
});

it('no newer bundle: current', async () => {
  expect(await ota.checkOtaUpdate(client(null))).toBe('current');
});

it('a bundle that does not download, or a check that throws, leaves the running bundle: failed', async () => {
  expect(await ota.checkOtaUpdate(client({ downloads: false }))).toBe('failed');
  expect(await ota.checkOtaUpdate(client(new Error('offline')))).toBe('failed');
});

it('no client (a debug build, which runs Metro): off', async () => {
  expect(await ota.checkOtaUpdate(null)).toBe('off');
});

it('Galaxy Store forbids even JS self-updates, so an install from it never checks', async () => {
  installedBy('com.sec.android.app.samsungapps');
  const c = client({ downloads: true });
  expect(await ota.checkOtaUpdate(c)).toBe('off');
  expect(c.calls).toEqual([]);
});

it.each([
  ['Google Play (no updater module)', undefined],
  ['the website', 'com.google.android.packageinstaller'],
  ['adb', null],
])('an install from %s takes JS updates', async (_how, installer) => {
  if (installer !== undefined) installedBy(installer);
  expect(await ota.otaAllowed()).toBe(true);
});

it('iOS takes JS updates, and has no app updater of its own', async () => {
  setOS('ios');
  expect(await ota.otaAllowed()).toBe(true);
  expect(await require('../../../src/services/appUpdates/native').readAppUpdateInfo()).toBeNull();
  // Play's In-App Updates are Android only: on iOS a native change ships through App Review.
  NativeModules.PlayUpdate = { getInfo: jest.fn() };
  expect(await require('../../../src/services/appUpdates/playUpdate').checkPlayUpdate()).toBe('off');
  delete NativeModules.PlayUpdate;
});

it('an updater module that cannot answer does not block updates', async () => {
  NativeModules.AppUpdate = { getInfo: async () => { throw new Error('gone'); } };
  expect(await ota.otaAllowed()).toBe(true);
});

it('the client talks to our server with its client key', () => {
  jest.isolateModules(() => {
    const init = jest.fn(() => ({ checkForUpdate: jest.fn() }));
    jest.doMock('@hot-updater/react-native', () => ({ HotUpdater: { init } }));
    require('../../../src/services/otaUpdates/client');
    const options = (init.mock.calls[0] as unknown as [{ baseURL: string; requestHeaders: Record<string, string>; onError: (e: unknown) => void }])[0];
    expect(options.baseURL).toBe('https://ota.getoffgridai.co');
    expect(options.requestHeaders['x-api-key']).toMatch(/^hu_[0-9a-f]{48}$/);
    expect(() => options.onError(new Error('x'))).not.toThrow();
  });
});
