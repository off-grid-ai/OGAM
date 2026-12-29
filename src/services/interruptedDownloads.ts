import { Platform } from 'react-native';
import { useDownloadStore } from '../stores/downloadStore';
import logger from '../utils/logger';
import { modelDownloadService } from './modelDownloadService';
import { uniformDownloadId } from './modelDownloadService/uniformId';

/** The iPhone downloader's reason for a transfer that ended only because the app was closed. */
const APP_CLOSED = 'app_closed';

/**
 * Chat models that were downloading when the iPhone app was closed carry on when it opens again. iOS drops their
 * transfer, so each starts over through the same Retry the person would tap, three at a time. Android's downloader
 * keeps going without the app. A paused download and a real failure still wait for the person.
 */
export function continueInterruptedDownloads(): void {
  if (Platform.OS !== 'ios') return;
  for (const entry of Object.values(useDownloadStore.getState().downloads)) {
    if (entry.modelType !== 'text' || entry.status !== 'failed' || entry.errorCode !== APP_CLOSED) continue;
    logger.log(`[DL-SM] text:${entry.modelKey} stopped when the app was closed → starting again`);
    // Not awaited: a fourth download waits for a free slot.
    modelDownloadService.retry(uniformDownloadId('text', entry.modelKey)).catch(error =>
      logger.error('[App] Failed to continue a download after a restart:', error));
  }
}
