/**
 * Download-status classification + the DownloadEntry shape — the pure, zero-IO core of the
 * download subsystem. Lives here (not in the store) so pure consumers (e.g. downloadAggregate)
 * can use it without importing the store, which would make a util depend on a store (the
 * utils-stay-pure layering violation). The store imports and RE-EXPORTS these for back-compat,
 * so existing `from '../stores/downloadStore'` importers keep working.
 */
import { ModelKey } from './modelKey';
import type { ProgressRateSample } from '@offgrid/ui';

export type DownloadStatus =
  | 'pending'
  | 'running'
  | 'retrying'
  | 'paused'
  | 'waiting_for_network'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ModelType = 'text' | 'image' | 'video' | 'stt' | 'tts';

export interface DownloadEntry {
  modelKey: ModelKey
  downloadId: string
  modelId: string
  fileName: string
  quantization: string
  modelType: ModelType
  status: DownloadStatus
  bytesDownloaded: number
  totalBytes: number
  combinedTotalBytes: number
  progress: number
  /** Last valid byte observation. The canonical store owns rate sampling, not each view. */
  rateSample?: ProgressRateSample;
  /** Live byte rate measured between canonical progress events. */
  bytesPerSecond?: number
  mmProjDownloadId?: string
  mmProjBytesDownloaded?: number
  /** Bytes of the job's other files already fetched: a split model's later parts and its MTP head.
   *  They download before the weights and count toward the one progress bar. */
  companionBytesDownloaded?: number
  mmProjStatus?: DownloadStatus
  mmProjFileName?: string
  mmProjFileSize?: number
  errorMessage?: string
  errorCode?: string
  createdAt: number
  metadataJson?: string
}

/**
 * Statuses that count as "an active download is in flight for this modelKey".
 * Use this to guard against duplicate starts (rapid double-tap) so we never
 * have two parallel native downloads racing on the same logical file.
 */
const ACTIVE_STATUSES = new Set<DownloadStatus>([
  'pending',
  'running',
  'retrying',
  'waiting_for_network',
  'processing',
]);

export function isActiveStatus(status: DownloadStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

/**
 * A failed/retriable download. It is NOT active, but it still NEEDS the user (retry or
 * remove) — so surfaces that answer "is there download work outstanding?" (the Download
 * Manager badge + count) must include it. Device 2026-07-15: failed downloads never showed
 * on the icon badge, so a stuck download had no signal to open the manager.
 */
export function isFailedStatus(status: DownloadStatus): boolean {
  return status === 'failed';
}

/**
 * The ONE download-state classification every view must use. `isActiveStatus`
 * lumps queued (`pending`) in with actively-transferring rows; these split that
 * so a queued item renders the clock (not "downloading 0%") and an "active"
 * count can separate the two — consistently across every tab, the card, the
 * Download Manager count, and the badge. Never re-derive `status === 'pending'`
 * inline in a view; call these so the classification can't drift per-surface.
 */
export function isQueuedStatus(status: DownloadStatus): boolean {
  return status === 'pending';
}

export function isDownloadingStatus(status: DownloadStatus): boolean {
  return isActiveStatus(status) && status !== 'pending';
}

/** Bytes a download has fetched across its whole job: the weights, the vision projector, and the
 *  other files (a split model's later parts, an MTP head). One number for every progress caption. */
export function jobBytesDownloaded(entry: { bytesDownloaded?: number; mmProjBytesDownloaded?: number; companionBytesDownloaded?: number }): number {
  return (entry.bytesDownloaded ?? 0) + (entry.mmProjBytesDownloaded ?? 0) + (entry.companionBytesDownloaded ?? 0);
}

/** Stands in for a download number that now belongs to another model's download. */
export const letGoId = (modelKey: ModelKey, part: 'model' | 'mmproj'): string => `let-go:${part}:${modelKey}`;
export const isLetGoId = (id: string | undefined): boolean => !!id?.startsWith('let-go:');
