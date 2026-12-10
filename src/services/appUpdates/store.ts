import { create } from 'zustand';

/** A new version of the whole app, downloaded and waiting for the person's go. */
export interface ReadyUpdate {
  /** 'apk': our own APK (website, GitHub); 'play': a Google Play release Play has downloaded. */
  source: 'apk' | 'play';
  /** Shown to the person; Play does not say it before the install. */
  versionName: string | null;
  versionCode: number;
  /** The checked APK on disk ('apk' only). */
  path: string | null;
}

interface AppUpdateState {
  ready: ReadyUpdate | null;
  installing: boolean;
  /** The person chose Later: the sheet stays away until the next launch. */
  dismissed: boolean;
  error: string | null;
}

export const useAppUpdateStore = create<AppUpdateState>(() => ({ ready: null, installing: false, dismissed: false, error: null }));

export const INSTALL_FAILED = 'The update did not install. Try again.';
