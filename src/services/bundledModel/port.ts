import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

/** Where one pack is on its way to the phone. The same contract on every platform; a platform with no
 *  pack system answers "not_installed" for every pack. */
type PackStatus =
  | 'not_installed'
  | 'unknown'
  | 'pending'
  | 'downloading'
  | 'transferring'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'waiting_for_wifi'
  | 'requires_confirmation';

export interface PackState {
  name: string;
  status: PackStatus;
  bytesDownloaded: number;
  totalBytes: number;
  errorCode: number;
  /** The folder that holds the pack's files once it has arrived; null before. */
  assetsPath: string | null;
}

export interface BundledModelPort {
  /** Android's pack files are ours to move (a rename). iOS keeps them in system-managed storage, so the
   *  app copies them out and then lets the system remove the pack. */
  canMoveFiles: boolean;
  /** The app's own native module answers. Every app build has it (Android, iOS 17+); only code running
   *  outside the app (tests, the web translation preview) has none, and there nothing is downloaded. */
  inApp: boolean;
  getPacks(names: readonly string[]): Promise<Record<string, PackState>>;
  fetch(names: readonly string[]): Promise<Record<string, PackState>>;
  removePack(name: string): Promise<boolean>;
  /** On a connection that costs nothing by the byte (Wi-Fi), so 1.5 GB may be fetched without asking. */
  onFreeNetwork(): Promise<boolean>;
  /** On any connection to the internet. */
  isOnline(): Promise<boolean>;
  onPack(listener: (state: PackState) => void): () => void;
}

const EVENT = 'BundledModelPack';

function absent(names: readonly string[]): Record<string, PackState> {
  return Object.fromEntries(names.map(name => [name, {
    name, status: 'not_installed' as const, bytesDownloaded: 0, totalBytes: 0, errorCode: 0, assetsPath: null,
  }]));
}

/** No pack system on this platform: nothing ever arrives. */
const noPacks: BundledModelPort = {
  canMoveFiles: false,
  inApp: false,
  getPacks: async names => absent(names),
  fetch: async names => absent(names),
  removePack: async () => false,
  onFreeNetwork: async () => false,
  isOnline: async () => true,
  onPack: () => () => {},
};

function nativePort(canMoveFiles: boolean, native: {
  getPacks(names: string[]): Promise<Record<string, PackState>>;
  fetch(names: string[]): Promise<Record<string, PackState>>;
  removePack(name: string): Promise<boolean>;
  onFreeNetwork?(): Promise<boolean>;
  isOnline?(): Promise<boolean>;
}): BundledModelPort {
  const emitter = new NativeEventEmitter(native as never);
  return {
    canMoveFiles,
    inApp: true,
    getPacks: names => native.getPacks([...names]),
    fetch: names => native.fetch([...names]),
    removePack: name => native.removePack(name),
    onFreeNetwork: async () => (await native.onFreeNetwork?.()) ?? false,
    isOnline: async () => (await native.isOnline?.()) ?? true,
    onPack: listener => {
      const sub = emitter.addListener(EVENT, listener);
      return () => sub.remove();
    },
  };
}

/** Android (Play AI packs) and iOS 26+ (Apple-hosted asset packs) answer from native; iOS 17-25 has the
 *  module too and answers "not_installed". Anything else has no packs. */
export const bundledModelPort: BundledModelPort = NativeModules.BundledModel
  ? nativePort(Platform.OS === 'android', NativeModules.BundledModel)
  : noPacks;
