import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

/** What the AppUpdate native module reports (android/appupdate, built only outside Google Play). */
export interface AppUpdateInfo {
  packageName: string;
  versionCode: number;
  /** The package that installed this app (a store, the system package installer, or null). */
  installer: string | null;
  /** Whether Android lets this app ask to install packages ("Install unknown apps"). */
  canRequestInstalls: boolean;
}

export type InstallStatus = 'confirming' | 'installed' | 'failed';

interface AppUpdateNative {
  getInfo(): Promise<AppUpdateInfo>;
  /** null when the APK may replace this app; otherwise why not. */
  checkApk(path: string, sha256: string): Promise<string | null>;
  openInstallPermission(): void;
  install(path: string): Promise<null>;
}

export const INSTALL_STATUS_EVENT = 'AppUpdateInstallStatus';

/** The native updater, or null where there is none (iOS, and Android builds for Google Play). */
export function appUpdateNative(): AppUpdateNative | null {
  return Platform.OS === 'android' ? ((NativeModules.AppUpdate as AppUpdateNative | undefined) ?? null) : null;
}

/** Who installed this app and what it is, or null where the updater is not built in. Never throws. */
export async function readAppUpdateInfo(): Promise<AppUpdateInfo | null> {
  const native = appUpdateNative();
  if (!native) return null;
  try {
    return await native.getInfo();
  } catch {
    return null;
  }
}

/** Calls back with each PackageInstaller outcome; returns what stops listening. */
export function onInstallStatus(callback: (status: InstallStatus, message: string | null) => void): () => void {
  const native = appUpdateNative();
  if (!native) return () => {};
  const subscription = new NativeEventEmitter(NativeModules.AppUpdate).addListener(
    INSTALL_STATUS_EVENT,
    (event: { status: InstallStatus; message: string | null }) => callback(event.status, event.message),
  );
  return () => subscription.remove();
}
