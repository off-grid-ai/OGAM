import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { useDownloadStore, type DownloadEntry } from '../stores/downloadStore';
import logger from '../utils/logger';
import { modelDownloadService } from './modelDownloadService';
import { uniformDownloadId } from './modelDownloadService/uniformId';
import { modelManager } from './modelManager';

/** The iPhone downloader's reason for a transfer that ended only because the app was closed. */
const APP_CLOSED = 'app_closed';

/** The download finished as the app went away: its file is in the models folder, whole. */
async function arrivedWhole(entry: DownloadEntry): Promise<boolean> {
  const path = `${modelManager.getModelsDirectory()}/${entry.fileName}`;
  if (!entry.totalBytes || !(await RNFS.exists(path))) return false;
  return Number((await RNFS.stat(path)).size) >= entry.totalBytes;
}

/**
 * Chat models that were downloading when the app was closed carry on when it opens again, through the same Retry the
 * person would tap. iOS drops their transfer, so each starts over, three at a time. Android's downloader keeps going
 * without the app, so there it is only the one that finished unseen: its file is whole, and Retry adds the model
 * without downloading it again. A paused download and a real failure still wait for the person.
 */
export function continueInterruptedDownloads(): void {
  for (const entry of Object.values(useDownloadStore.getState().downloads)) {
    if (entry.modelType !== 'text' || entry.status !== 'failed') continue;
    if (Platform.OS === 'ios' && entry.errorCode !== APP_CLOSED) continue;
    // Not awaited: a fourth download waits for a free slot.
    carryOn(entry).catch(error => logger.error('[App] Failed to continue a download after a restart:', error));
  }
}

async function carryOn(entry: DownloadEntry): Promise<void> {
  if (Platform.OS !== 'ios' && !(await arrivedWhole(entry))) return;
  logger.log(`[DL-SM] text:${entry.modelKey} stopped when the app was closed → carrying on`);
  await modelDownloadService.retry(uniformDownloadId('text', entry.modelKey));
}
