import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import logger from '../../utils/logger';
import { INSTALL_FAILED, useAppUpdateStore } from './store';

/**
 * Google Play builds take a new store release without the person opening the Play Store: Play's
 * In-App Updates download it in the background (after Play's own "Update?" prompt), then our sheet
 * asks to restart and Play installs it. Play does all of it; the app never installs an APK itself
 * on Play. A release Play marks priority 4 or 5 takes the screen until it is installed.
 */

const PLAY_PACKAGE = 'co.getoffgridai';
const PLAY_STORE_INSTALLER = 'com.android.vending';
const PLAY_STATUS_EVENT = 'PlayUpdateStatus';
/** Play's update priority (0-5, set per release) from which the update takes the screen. */
const IMMEDIATE_PRIORITY = 4;

interface PlayUpdateInfo {
  packageName: string;
  installer: string | null;
  availability: 'available' | 'inProgress' | 'none' | 'unknown';
  /** A flexible update finished downloading earlier and waits for its restart. */
  downloaded: boolean;
  versionCode: number;
  priority: number;
  flexibleAllowed: boolean;
  immediateAllowed: boolean;
}

interface PlayUpdateNative {
  getInfo(): Promise<PlayUpdateInfo>;
  start(type: 'flexible' | 'immediate'): Promise<boolean>;
  complete(): Promise<null>;
}

type PlayUpdateOutcome = 'started' | 'ready' | 'current' | 'failed' | 'off';

function playNative(): PlayUpdateNative | null {
  return Platform.OS === 'android' ? ((NativeModules.PlayUpdate as PlayUpdateNative | undefined) ?? null) : null;
}

function markReady(versionCode: number): void {
  useAppUpdateStore.setState({ ready: { source: 'play', versionName: null, versionCode, path: null }, error: null });
}

/**
 * Asks Play for a newer release of this Play install and starts its update flow. Never throws.
 * @public Driven directly by the Play journey tests.
 */
export async function checkPlayUpdate(): Promise<PlayUpdateOutcome> {
  const native = playNative();
  if (!native) return 'off';
  try {
    const info = await native.getInfo();
    if (info.packageName !== PLAY_PACKAGE || info.installer !== PLAY_STORE_INSTALLER) return 'off';
    if (info.downloaded) {
      markReady(info.versionCode);
      return 'ready';
    }
    // An immediate update the person left half way (the app was closed) resumes, as Play asks.
    if (info.availability === 'inProgress' && info.immediateAllowed) {
      await native.start('immediate');
      return 'started';
    }
    if (info.availability !== 'available') return 'current';
    const urgent = info.priority >= IMMEDIATE_PRIORITY && info.immediateAllowed;
    if (!urgent && !info.flexibleAllowed) return 'current';
    await native.start(urgent ? 'immediate' : 'flexible');
    return 'started';
  } catch (error) {
    logger.warn('[PlayUpdate] check failed:', error);
    return 'failed';
  }
}

/** Installs the downloaded Play release; Play restarts the app. */
export async function completePlayUpdate(): Promise<boolean> {
  const native = playNative();
  if (!native) return false;
  try {
    useAppUpdateStore.setState({ installing: true, error: null });
    await native.complete();
    return true;
  } catch (error) {
    logger.warn('[PlayUpdate] install failed:', error);
    useAppUpdateStore.setState({ installing: false, error: INSTALL_FAILED });
    return false;
  }
}

/** After boot: follow Play's download, then look for a newer release. Returns what stops listening. */
export function startPlayUpdates(): () => void {
  const native = playNative();
  if (!native) return () => {};
  const subscription = new NativeEventEmitter(NativeModules.PlayUpdate).addListener(
    PLAY_STATUS_EVENT,
    (event: { status: string }) => {
      if (event.status === 'downloaded') {
        native.getInfo().then(info => markReady(info.versionCode), () => markReady(0));
      } else if (event.status === 'failed') {
        logger.warn('[PlayUpdate] Play did not download the update');
      }
    },
  );
  checkPlayUpdate().catch(logger.warn); // never throws
  return () => subscription.remove();
}
