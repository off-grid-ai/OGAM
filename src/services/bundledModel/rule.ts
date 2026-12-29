import type { PackState } from './port';

/**
 * What the packs mean for the person:
 *  - absent:   no pack is coming (a sideloaded build, a platform with none). The regular download serves.
 *  - arriving: on its way; `waitsForWifi` when Play holds it for Wi-Fi.
 *  - stopped:  it was coming and stopped; `reason` says why. A pack the person canceled waits for their Retry.
 *  - arrived:  every pack is on the phone, with the folder of each.
 */
export type BundledModelState =
  | { kind: 'absent' }
  | { kind: 'arriving'; bytes: number; total: number; waitsForWifi: boolean }
  | { kind: 'stopped'; bytes: number; total: number; reason: PackStop }
  | { kind: 'arrived'; paths: Record<string, string> };

/** Why a pack stopped, as the download row's code: fixed words, so the numbers can be counted. */
type PackStop = 'pack_canceled' | 'pack_network' | 'pack_storage' | 'pack_refused' | 'pack_failed';

/** Play's AiPackErrorCode for the causes worth telling apart; every other failure is `pack_failed`. */
const PLAY_REASONS: Readonly<Record<number, PackStop>> = {
  [-6]: 'pack_network', // NETWORK_ERROR
  [-10]: 'pack_storage', // INSUFFICIENT_STORAGE
  [-7]: 'pack_refused', // ACCESS_DENIED
  [-13]: 'pack_refused', // APP_NOT_OWNED
  [-15]: 'pack_refused', // UNRECOGNIZED_INSTALLATION
};

function stopReason(states: readonly PackState[]): PackStop | null {
  if (states.some(s => s.status === 'canceled')) return 'pack_canceled';
  const failed = states.find(s => s.status === 'failed');
  return failed ? PLAY_REASONS[failed.errorCode] ?? 'pack_failed' : null;
}

export function bundledModelState(
  packs: Readonly<Record<string, PackState>>,
  names: readonly string[],
  sizes: Readonly<Record<string, number>>,
): BundledModelState {
  const states = names.map(name => packs[name]);
  if (states.every(s => s?.status === 'completed' && s.assetsPath)) {
    return { kind: 'arrived', paths: Object.fromEntries(states.map(s => [s!.name, s!.assetsPath!])) };
  }
  // A pack Play has not heard of means no packs ship with this install.
  if (states.some(s => !s || s.status === 'not_installed' || s.status === 'unknown')) return { kind: 'absent' };
  // A pack that has arrived counts its whole size; one on its way, what it has so far.
  const total = names.reduce((sum, name) => sum + (packs[name].totalBytes || sizes[name]), 0);
  const bytes = names.reduce((sum, name) => {
    const s = packs[name];
    return sum + (s.status === 'completed' ? (s.totalBytes || sizes[name]) : s.bytesDownloaded);
  }, 0);
  const reason = stopReason(states.map(s => s!));
  if (reason) return { kind: 'stopped', bytes, total, reason };
  // Every other status is on its way (pending, downloading, transferring, held for Wi-Fi or a tap) or
  // landed and waiting for the rest.
  return { kind: 'arriving', bytes, total, waitsForWifi: states.some(s => s!.status === 'waiting_for_wifi') };
}

/**
 * Whether to ask for the packs now. Play starts fast-follow packs by itself after a store install, but a
 * download it paused, dropped or never started (and every local-testing install) stays "not_installed"
 * until the app asks. A build with no packs (sideloaded) answers the ask with an error, and the regular
 * download serves as before.
 */
export function asksForPacks(packs: Readonly<Record<string, PackState | undefined>>, names: readonly string[]): boolean {
  return names.some(name => packs[name]?.status === 'not_installed');
}
