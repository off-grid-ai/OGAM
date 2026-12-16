/**
 * Website and GitHub installs update themselves, binary and all, through the real service, the
 * real sheet and the real store. Faked only at the device boundary: the network (manifest, APK),
 * the disk (memfs, real sha256), and the AppUpdate native module, which keeps the checks
 * ApkCheck.kt makes (ApkCheckTest proves those) and plays PackageInstaller's answers.
 *
 * A store install, or a Google Play build (no native updater at all), never updates itself.
 */
import nacl from 'tweetnacl';
import { decodeUTF8, encodeBase64 } from 'tweetnacl-util';
import { createHash } from 'node:crypto';
import React from 'react';
import { NativeModules } from 'react-native';
import { GB, installNativeBoundary, requireRTL, type NativeBoundary } from '../../harness/nativeBoundary';

// The first render loads the app's theme and sheet modules cold.
jest.setTimeout(120_000);

const MANIFEST = 'https://mobile-runtime.getoffgridai.co/android/app/manifest.json';
const APK_URL = 'https://mobile-runtime.getoffgridai.co/android/app/OffgridMobile-v0.0.132.apk';
const DAY = 24 * 60 * 60 * 1000;
const OURS = 'ours';
const keys = nacl.sign.keyPair();
/** The persisted key-value store (the jest stub exports it with or without a default). */
const storage = () => { const m = require('@react-native-async-storage/async-storage'); return m.default ?? m; };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** What each APK body "is" when Android reads its archive: package, version and signer. */
const APKS: Record<string, { packageName: string; versionCode: number; signer: string }> = {
  'apk 132': { packageName: 'ai.offgridmobile', versionCode: 132, signer: OURS },
  'apk 132 by someone else': { packageName: 'ai.offgridmobile', versionCode: 132, signer: 'evil' },
};

function release(over: Record<string, unknown> = {}) {
  return {
    packageName: 'ai.offgridmobile', versionCode: 132, versionName: '0.0.132', url: APK_URL,
    sha256: sha('apk 132'), bytes: 7, rollout: 100, ...over,
  };
}
const manifest = (releases: unknown[] = [release()]) => JSON.stringify({ schema: 1, releases });
const signed = (body: string, secretKey = keys.secretKey) => encodeBase64(nacl.sign.detached(decodeUTF8(body), secretKey));

interface World {
  boundary: NativeBoundary;
  fetched: string[];
  installs: string[];
  permissionOpened: () => number;
  allowInstalls: () => void;
  answer: (status: string, message?: string) => void;
  selfUpdate: typeof import('../../../src/services/appUpdates/selfUpdate');
}

function world(opts: {
  installer?: string | null; packageName?: string; native?: boolean; body?: string; signature?: string; apk?: string;
  apkStatus?: number; manifestStatus?: number; canRequestInstalls?: boolean; bucket?: string; installFails?: boolean;
} = {}): World {
  const boundary = installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 8 * GB, availBytes: 6 * GB } });
  const body = opts.body ?? manifest();
  const fetched: string[] = [];
  global.fetch = jest.fn(async (url: string) => {
    fetched.push(url);
    const text = url === MANIFEST ? body : url === `${MANIFEST}.sig` ? (opts.signature ?? signed(body)) : null;
    return { ok: text !== null && !opts.manifestStatus, status: opts.manifestStatus ?? (text === null ? 404 : 200), text: async () => text ?? '' };
  }) as unknown as typeof fetch;
  boundary.fs!.serveRemoteFile(APK_URL, { body: opts.apk ?? 'apk 132', statusCode: opts.apkStatus });
  if (opts.bucket !== undefined) storage().setItem('@appUpdates/bucket', opts.bucket);

  const installs: string[] = [];
  let canRequestInstalls = opts.canRequestInstalls ?? true;
  let permissionOpened = 0;
  if (opts.native !== false) {
    NativeModules.AppUpdate = {
      getInfo: jest.fn(async () => ({
        packageName: opts.packageName ?? 'ai.offgridmobile', versionCode: 131,
        installer: opts.installer === undefined ? 'com.google.android.packageinstaller' : opts.installer, canRequestInstalls,
      })),
      // As ApkCheck.refusal: hash, package, newer version, same signer.
      checkApk: jest.fn(async (path: string, expected: string) => {
        const text = await boundary.fs!.module.readFile(path, 'utf8');
        const apk = APKS[text];
        if (sha(text) !== expected) return 'sha256 does not match the manifest';
        if (!apk || apk.packageName !== 'ai.offgridmobile') return 'package null is not ai.offgridmobile';
        if (apk.versionCode <= 131) return 'version is not newer';
        return apk.signer === OURS ? null : 'signed with a different key';
      }),
      openInstallPermission: jest.fn(() => { permissionOpened += 1; }),
      install: jest.fn(async (path: string) => {
        if (opts.installFails) throw new Error('session failed');
        installs.push(path);
        return null;
      }),
      addListener: jest.fn(),
      removeListeners: jest.fn(),
    };
  }
  const selfUpdate = require('../../../src/services/appUpdates/selfUpdate');
  return {
    boundary, fetched, installs, selfUpdate,
    permissionOpened: () => permissionOpened,
    allowInstalls: () => { canRequestInstalls = true; },
    answer: (status, message) => boundary.litertEvents.emit('AppUpdateInstallStatus', { status, message: message ?? null }),
  };
}

const check = (w: World, now = DAY, extra: Record<string, unknown> = {}) =>
  w.selfUpdate.checkAppUpdate({ now, source: { manifestUrl: MANIFEST, publicKey: encodeBase64(keys.publicKey) }, ...extra });

/** The service as App starts it: it checks, and listens for the person coming back to the app. */
async function startReady(w: World): Promise<() => void> {
  const stop = w.selfUpdate.startAppUpdates({ now: DAY, source: { manifestUrl: MANIFEST, publicKey: encodeBase64(keys.publicKey) } });
  await requireRTL().waitFor(() => expect(w.selfUpdate.useAppUpdateStore.getState().ready).not.toBeNull());
  return stop;
}

afterEach(() => {
  delete NativeModules.AppUpdate;
});

it('a website install downloads the newer version, asks once, and hands it to Android to install', async () => {
  const w = world();
  expect(await check(w)).toBe('ready');
  const ready = w.selfUpdate.useAppUpdateStore.getState().ready!;
  expect(ready).toMatchObject({ versionName: '0.0.132', versionCode: 132 });
  expect(w.boundary.fs!.listFiles('/caches')).toEqual([ready.path]);

  const { render, fireEvent, waitFor } = requireRTL();
  const { AppUpdateSheet } = require('../../../src/components/AppUpdateSheet');
  const screen = render(<AppUpdateSheet />);
  expect(screen.getByText('A new version of Off Grid AI is ready')).toBeTruthy();
  expect(screen.getByText(/Off Grid AI restarts on the new version/)).toBeTruthy();
  fireEvent.press(screen.getByTestId('app-update-install'));
  await waitFor(() => expect(w.installs).toEqual([ready.path]));
  expect(screen.getByText('Installing…')).toBeTruthy();
});

it('without "Install unknown apps" allowed, Install opens that switch; back with it on, the install carries on', async () => {
  const w = world({ canRequestInstalls: false });
  const stop = await startReady(w);
  expect(await w.selfUpdate.installAppUpdate()).toBe('permission');
  expect(w.permissionOpened()).toBe(1);
  expect(w.installs).toEqual([]);
  w.allowInstalls();
  w.boundary.emitAppStateChange('active');
  await requireRTL().waitFor(() => expect(w.installs).toHaveLength(1));
  stop();
});

it('back from the switch without allowing it, nothing reopens and Install still asks', async () => {
  const w = world({ canRequestInstalls: false });
  const stop = await startReady(w);
  await w.selfUpdate.installAppUpdate();
  w.boundary.emitAppStateChange('background');
  w.boundary.emitAppStateChange('active');
  w.boundary.emitAppStateChange('active');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(w.permissionOpened()).toBe(1);
  expect(w.installs).toEqual([]);
  expect(await w.selfUpdate.installAppUpdate()).toBe('permission');
  expect(w.permissionOpened()).toBe(2);
  stop();
});

it('when Android does not install it, the sheet says so and Install works again', async () => {
  const w = world();
  const stop = w.selfUpdate.startAppUpdates({ now: DAY, source: { manifestUrl: MANIFEST, publicKey: encodeBase64(keys.publicKey) } });
  const { render, fireEvent, waitFor } = requireRTL();
  const { AppUpdateSheet } = require('../../../src/components/AppUpdateSheet');
  const screen = render(<AppUpdateSheet />);
  await waitFor(() => expect(screen.getByTestId('app-update-install')).toBeTruthy());
  fireEvent.press(screen.getByTestId('app-update-install'));
  await waitFor(() => expect(w.installs).toHaveLength(1));
  w.answer('confirming');
  expect(w.selfUpdate.useAppUpdateStore.getState().installing).toBe(true);
  w.answer('failed', 'INSTALL_FAILED_INSUFFICIENT_STORAGE');
  await waitFor(() => expect(screen.getByTestId('app-update-error')).toBeTruthy());
  expect(screen.getByText('Install')).toBeTruthy();
  stop();
});

it('a session that cannot start reports the failure instead of hanging on Installing', async () => {
  const w = world({ installFails: true });
  await check(w);
  expect(await w.selfUpdate.installAppUpdate()).toBe('failed');
  expect(w.selfUpdate.useAppUpdateStore.getState()).toMatchObject({ installing: false, error: 'The update did not install. Try again.' });
});

it('Later puts the sheet away until the next launch', async () => {
  const w = world();
  await check(w);
  const { render, fireEvent } = requireRTL();
  const { AppUpdateSheet } = require('../../../src/components/AppUpdateSheet');
  const screen = render(<AppUpdateSheet />);
  fireEvent.press(screen.getByTestId('app-update-later'));
  expect(screen.queryByText('A new version of Off Grid AI is ready')).toBeNull();
  expect(w.installs).toEqual([]);
});

it.each([
  ['Galaxy Store', 'com.sec.android.app.samsungapps'],
  ['Aptoide', 'cm.aptoide.pt'],
  ['Uptodown', 'com.uptodown'],
  ['Google Play', 'com.android.vending'],
])('an install from %s never updates itself: its store sends updates', async (_store, installer) => {
  const w = world({ installer });
  expect(await check(w)).toBe('off');
  expect(await w.selfUpdate.checkAppUpdate()).toBe('off');
  expect(w.fetched).toEqual([]);
});

it('the Google Play build has no updater, so nothing is fetched', async () => {
  const w = world({ native: false });
  w.selfUpdate.startAppUpdates({ now: DAY, source: { manifestUrl: MANIFEST, publicKey: encodeBase64(keys.publicKey) } })();
  expect(await check(w)).toBe('off');
  expect(await w.selfUpdate.installAppUpdate()).toBe('none');
  expect(w.fetched).toEqual([]);
});

it('a co.getoffgridai APK from the website never updates itself', async () => {
  const w = world({ packageName: 'co.getoffgridai' });
  expect(await check(w)).toBe('off');
});

it.each([
  ['adb', null],
  ['Obtainium', 'dev.imranr.obtainium'],
  ['an earlier self-update', 'ai.offgridmobile'],
])('an install by %s updates itself', async (_how, installer) => {
  expect(await check(world({ installer }))).toBe('ready');
});

it('checks at most once a day, unless asked to check now', async () => {
  const w = world({ body: manifest([release({ versionCode: 131 })]) });
  expect(await check(w, DAY)).toBe('current');
  expect(await check(w, DAY + 1000)).toBe('later');
  expect(await check(w, DAY + 2000, { force: true })).toBe('current');
  expect(w.fetched.filter(u => u === MANIFEST)).toHaveLength(2);
});

it('Later, then a restart the same day, still offers the update already downloaded, without asking the server', async () => {
  const w = world();
  expect(await check(w, DAY)).toBe('ready');
  // A new launch: nothing is in memory yet.
  w.selfUpdate.useAppUpdateStore.setState({ ready: null });
  expect(await check(w, DAY + 1000)).toBe('ready');
  expect(w.selfUpdate.useAppUpdateStore.getState().ready).toMatchObject({ source: 'apk', versionCode: 132 });
  // The APK already downloaded is checked again, not fetched again.
  expect(await check(w, DAY + 2000, { force: true })).toBe('ready');
  expect(w.fetched.filter(u => u === MANIFEST)).toHaveLength(2);
});

it('a launch that cannot reach the server does not use up the day: the next launch checks again', async () => {
  const w = world({ manifestStatus: 503 });
  expect(await check(w, DAY)).toBe('failed');
  expect(await check(w, DAY + 1000)).toBe('failed');
  expect(w.fetched.filter(u => u === MANIFEST)).toHaveLength(2);
});

it('with no newer release it is current and drops any leftover download', async () => {
  const w = world({ body: manifest([release({ versionCode: 131 })]) });
  w.boundary.fs!.seedTextFile('/caches/app-update-130.apk', 'old');
  expect(await check(w)).toBe('current');
  expect(w.boundary.fs!.listFiles('/caches')).toEqual([]);
  expect(w.selfUpdate.useAppUpdateStore.getState().ready).toBeNull();
});

it('a release rolls out by bucket: a phone above the rollout waits, and gets it once the rollout reaches it', async () => {
  const w = world({ body: manifest([release({ rollout: 10 })]), bucket: '42' });
  expect(await check(w)).toBe('current');
  const w2 = world({ body: manifest([release({ rollout: 50 })]), bucket: '42' });
  expect(await check(w2, 3 * DAY)).toBe('ready');
});

it('a fresh install picks its rollout bucket once and keeps it', async () => {
  const w = world({ body: manifest([release({ rollout: 0 })]) });
  expect(await check(w)).toBe('current');
  const AsyncStorage = storage();
  const bucket = await AsyncStorage.getItem('@appUpdates/bucket');
  expect(Number(bucket)).toBeGreaterThanOrEqual(0);
  expect(Number(bucket)).toBeLessThan(100);
  await check(w, 3 * DAY);
  expect(await AsyncStorage.getItem('@appUpdates/bucket')).toBe(bucket);
});

it('a bucket saved out of range is replaced', async () => {
  const w = world({ bucket: '250' });
  await check(w);
  const AsyncStorage = storage();
  expect(Number(await AsyncStorage.getItem('@appUpdates/bucket'))).toBeLessThan(100);
});

it.each([
  ['a manifest signed with another key', { signature: signed(manifest(), nacl.sign.keyPair().secretKey) }],
  ['a manifest that does not answer', { manifestStatus: 503 }],
  ['an APK that does not download', { apkStatus: 404 }],
  ['an APK whose bytes changed on the way', { apk: 'apk 132 tampered' }],
  ['an APK signed with someone else\'s key', { apk: 'apk 132 by someone else', body: manifest([release({ sha256: sha('apk 132 by someone else') })]) }],
])('%s is never offered, and nothing is left on disk', async (_case, opts) => {
  const w = world(opts as Parameters<typeof world>[0]);
  expect(await check(w)).toBe('failed');
  expect(w.selfUpdate.useAppUpdateStore.getState().ready).toBeNull();
  expect(w.boundary.fs!.listFiles('/caches')).toEqual([]);
});
