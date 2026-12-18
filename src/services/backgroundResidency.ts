import { t } from '@offgrid/i18n';
import {
  nativeMeshResidencyBoundary,
  type MeshResidencySnapshot,
} from './sync/nativeMeshResidency';

/**
 * Who is keeping Off Grid AI reachable in the background. On Android one foreground service does
 * it for everyone; this counts the reasons, so Sync stopping never cuts off the Gateway, and the
 * other way round. On iOS the service does not exist and every hold reports `foreground_only`.
 */
export type ResidencyReason = 'sync' | 'gateway';

const holders = new Set<ResidencyReason>();
let started: Promise<MeshResidencySnapshot> | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** Run one change at a time, so a hold and a release that cross never leave the service wrong. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

/** The notification says why the app is still running, in the words of whoever holds it. */
function describeHolders(): Promise<void> {
  const gateway = holders.has('gateway');
  const sync = holders.has('sync');
  const [title, text] = gateway && sync
    ? [t('Sync and Gateway are on'), t('Your devices stay connected, and they can use this phone\'s model.')]
    : gateway
      ? [t('Gateway is on'), t('Your other devices can use this phone\'s model.')]
      : [t('Personal Mesh is on'), t('This device stays reachable to your other devices.')];
  return nativeMeshResidencyBoundary.describe(title, text);
}

/** Keep the app reachable for this reason. Starts the service for the first reason only. */
export function holdBackgroundResidency(reason: ResidencyReason): Promise<MeshResidencySnapshot> {
  return serial(async () => {
    holders.add(reason);
    await describeHolders();
    if (reason === 'gateway') await nativeMeshResidencyBoundary.keepAwake(true);
    if (!started) {
      started = nativeMeshResidencyBoundary.begin();
      started.catch(() => { started = null; });
    }
    return started;
  });
}

/** Drop this reason. The service stops when the last reason goes. Safe to call when not held. */
export function releaseBackgroundResidency(reason: ResidencyReason): Promise<void> {
  return serial(async () => {
    holders.delete(reason);
    if (reason === 'gateway') await nativeMeshResidencyBoundary.keepAwake(false);
    if (holders.size > 0) {
      await describeHolders();
      return;
    }
    // Always ask, even when this run never started it: ending is idempotent, and it clears a
    // notification a crashed run left behind.
    started = null;
    await nativeMeshResidencyBoundary.end();
  });
}

/** Read the service's current state, after Android may have stopped it. */
export function backgroundResidencyState(): Promise<MeshResidencySnapshot> {
  return nativeMeshResidencyBoundary.state();
}

export function backgroundResidencyHolders(): ResidencyReason[] {
  return [...holders];
}
