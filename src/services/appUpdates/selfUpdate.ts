import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import RNFS from 'react-native-fs';
import logger from '../../utils/logger';
import { chooseRelease, verifyAppManifest } from './manifest';
import { appUpdateNative, onInstallStatus, readAppUpdateInfo, type AppUpdateInfo } from './native';
import { completePlayUpdate } from './playUpdate';
import { INSTALL_FAILED, useAppUpdateStore } from './store';

export { useAppUpdateStore } from './store';

/**
 * The app updates itself, binary and all, when it was installed from our website or GitHub
 * (package ai.offgridmobile). A store install never does: its store sends updates (and Galaxy
 * Store forbids self-update). Google Play builds do not even contain the updater.
 *
 *  1. At most once a day: fetch the signed manifest, pick the newest release for this install's
 *     rollout bucket, download the APK, and check its sha256, package, version and signing key.
 *  2. The person is asked once (AppUpdateSheet); Install hands the APK to Android, which asks them
 *     to confirm, installs it and restarts the app. Chats, models and settings stay.
 */

/** Where the signed manifest lives, and the ed25519 key it must be signed with (raw 32 bytes, base64). */
export const APP_UPDATE_SOURCE = {
  manifestUrl: 'https://mobile-runtime.getoffgridai.co/android/app/manifest.json',
  publicKey: 'SqchriSGA3Rp/yl5XzWOapsCvTVDB3ZqbI0xIpwE/QM=',
};

/** The package that updates itself: our own-signed APK. The Google Play build has no updater in it. */
const SELF_UPDATE_PACKAGE = 'ai.offgridmobile';

/** Who may have installed an app that updates itself: no store is on this list. */
const SELF_UPDATE_INSTALLERS: ReadonlySet<string | null> = new Set([
  null, // adb, or an installer that did not record itself
  'com.android.packageinstaller', // a browser download, opened with the system installer
  'com.google.android.packageinstaller',
  'com.samsung.android.packageinstaller',
  'com.android.shell', // adb install
  'dev.imranr.obtainium', // Obtainium, which follows our GitHub releases
  SELF_UPDATE_PACKAGE, // the app itself, once it has updated itself
]);

export type AppUpdateOutcome = 'ready' | 'current' | 'later' | 'failed' | 'off';
export type InstallOutcome = 'installing' | 'permission' | 'none' | 'failed';

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = '@appUpdates/lastCheck';
const BUCKET_KEY = '@appUpdates/bucket';
/** The checked APK waiting for the person, so Later and a restart still find it. */
const READY_KEY = '@appUpdates/ready';
const APK_PREFIX = 'app-update-';

/** This install's place in a rollout, 0-99, kept for good so a rollout only ever grows. */
async function rolloutBucket(): Promise<number> {
  const saved = Number(await AsyncStorage.getItem(BUCKET_KEY));
  if (await AsyncStorage.getItem(BUCKET_KEY) !== null && Number.isInteger(saved) && saved >= 0 && saved < 100) return saved;
  const bucket = Math.floor(Math.random() * 100);
  await AsyncStorage.setItem(BUCKET_KEY, String(bucket));
  return bucket;
}

/** This install's details when it may update itself; null otherwise. */
async function selfUpdatingInstall(): Promise<AppUpdateInfo | null> {
  const info = await readAppUpdateInfo();
  return info?.packageName === SELF_UPDATE_PACKAGE && SELF_UPDATE_INSTALLERS.has(info.installer) ? info : null;
}

/** Deletes downloaded APKs this install no longer needs (installed, or older than the one kept). */
async function removeOldApks(keep: string | null): Promise<void> {
  const items = await RNFS.readDir(RNFS.CachesDirectoryPath);
  const stale = items.filter(item => item.name.startsWith(APK_PREFIX) && item.path !== keep);
  await Promise.all(stale.map(item => RNFS.unlink(item.path)));
}

interface SavedReady {
  versionName: string;
  versionCode: number;
  path: string;
  sha256: string;
}

/** The APK a check downloaded earlier, still on disk, newer than this install and still checking out. */
async function restoreReady(native: NonNullable<ReturnType<typeof appUpdateNative>>, info: AppUpdateInfo): Promise<boolean> {
  const saved = JSON.parse((await AsyncStorage.getItem(READY_KEY)) ?? 'null') as SavedReady | null;
  if (!saved || saved.versionCode <= info.versionCode || !(await RNFS.exists(saved.path))) return false;
  if (await native.checkApk(saved.path, saved.sha256)) return false;
  useAppUpdateStore.setState({ ready: { source: 'apk', versionName: saved.versionName, versionCode: saved.versionCode, path: saved.path }, error: null });
  return true;
}

/** No release for this install any more: its APK is gone, and so is the offer. */
async function forgetReady(): Promise<void> {
  await removeOldApks(null);
  await AsyncStorage.removeItem(READY_KEY);
  if (useAppUpdateStore.getState().ready?.source === 'apk') useAppUpdateStore.setState({ ready: null });
}

async function fetchText(url: string): Promise<string | null> {
  const response = await fetch(url, { cache: 'no-store' } as RequestInit);
  return response.ok ? response.text() : null;
}

/**
 * Looks for a newer release and downloads and checks it. `force` checks even if one ran today.
 * Never throws.
 */
export async function checkAppUpdate(
  { now = Date.now(), source = APP_UPDATE_SOURCE, force = false }: { now?: number; source?: typeof APP_UPDATE_SOURCE; force?: boolean } = {},
): Promise<AppUpdateOutcome> {
  const native = appUpdateNative();
  const info = await selfUpdatingInstall();
  if (!native || !info) return 'off';
  try {
    const last = Number(await AsyncStorage.getItem(LAST_CHECK_KEY)) || 0;
    // The daily limit is on asking the server; an APK already downloaded and checked is still offered.
    if (!force && now - last < CHECK_EVERY_MS) return (await restoreReady(native, info)) ? 'ready' : 'later';

    const [body, signature] = await Promise.all([fetchText(source.manifestUrl), fetchText(`${source.manifestUrl}.sig`)]);
    if (body === null || signature === null) return 'failed';
    const releases = verifyAppManifest(body, signature, source.publicKey);
    // Only a check that read the signed manifest counts: an offline launch tries again next time.
    await AsyncStorage.setItem(LAST_CHECK_KEY, String(now));
    const release = chooseRelease(releases, info.packageName, info.versionCode, await rolloutBucket());
    if (!release) {
      await forgetReady();
      return 'current';
    }

    const path = `${RNFS.CachesDirectoryPath}/${APK_PREFIX}${release.versionCode}.apk`;
    if (!(await RNFS.exists(path))) {
      // Download beside the final name, so an interrupted download is never taken for a whole one.
      const part = `${path}.part`;
      const result = await RNFS.downloadFile({ fromUrl: release.url, toFile: part }).promise;
      if (result.statusCode !== 200) {
        await RNFS.unlink(part);
        return 'failed';
      }
      await RNFS.moveFile(part, path);
    }
    const refusal = await native.checkApk(path, release.sha256);
    if (refusal) {
      logger.warn(`[AppUpdate] ${release.versionName} refused: ${refusal}`);
      await RNFS.unlink(path);
      return 'failed';
    }
    // The APK offered so far stays until this one has checked out.
    await removeOldApks(path);
    const saved: SavedReady = { versionName: release.versionName, versionCode: release.versionCode, path, sha256: release.sha256 };
    await AsyncStorage.setItem(READY_KEY, JSON.stringify(saved));
    useAppUpdateStore.setState({ ready: { source: 'apk', versionName: release.versionName, versionCode: release.versionCode, path }, error: null });
    return 'ready';
  } catch (error) {
    logger.warn('[AppUpdate] check failed:', error);
    return 'failed';
  }
}

/** Install sent the person to "Install unknown apps"; coming back with it allowed carries on. */
let awaitingPermission = false;

/**
 * Installs the ready update: a Play release through Play, our APK through PackageInstaller. Without
 * "Install unknown apps" allowed, opens that switch instead and answers 'permission'; when the person
 * comes back with it allowed, the install carries on by itself (startAppUpdates).
 */
export async function installAppUpdate(): Promise<InstallOutcome> {
  const ready = useAppUpdateStore.getState().ready;
  if (ready?.source === 'play') return (await completePlayUpdate()) ? 'installing' : 'failed';
  const native = appUpdateNative();
  if (!native || !ready?.path) return 'none';
  try {
    const info = await native.getInfo();
    if (!info.canRequestInstalls) {
      awaitingPermission = true;
      native.openInstallPermission();
      return 'permission';
    }
    useAppUpdateStore.setState({ installing: true, error: null });
    await native.install(ready.path);
    return 'installing';
  } catch (error) {
    logger.warn('[AppUpdate] install failed:', error);
    useAppUpdateStore.setState({ installing: false, error: INSTALL_FAILED });
    return 'failed';
  }
}

/** The person chose Later. */
export function dismissAppUpdate(): void {
  useAppUpdateStore.setState({ dismissed: true });
}

/**
 * Back from "Install unknown apps": install if the switch is now on. Never reopens the switch, so
 * coming back without allowing it leaves the sheet where it was.
 */
async function resumeAfterPermission(): Promise<void> {
  if (!awaitingPermission) return;
  awaitingPermission = false;
  const info = await readAppUpdateInfo();
  if (info?.canRequestInstalls) await installAppUpdate();
}

/** After boot: follow install outcomes, then look for a newer release. Returns what stops listening. */
export function startAppUpdates(options?: Parameters<typeof checkAppUpdate>[0]): () => void {
  const stopStatus = onInstallStatus((status, message) => {
    if (status === 'failed') {
      logger.warn('[AppUpdate] Android did not install the update:', message);
      useAppUpdateStore.setState({ installing: false, error: INSTALL_FAILED });
    }
  });
  const back = AppState.addEventListener('change', state => {
    if (state === 'active') resumeAfterPermission().catch(logger.warn);
  });
  checkAppUpdate(options).catch(logger.warn); // never throws
  return () => {
    stopStatus();
    back.remove();
  };
}
