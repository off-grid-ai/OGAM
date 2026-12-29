/**
 * Speech model downloads that outlived the app. Android's downloader keeps a transfer going after the app is
 * closed, so at launch each one is followed to its end, or installed if it finished meanwhile. A failed one keeps
 * its row with Retry.
 */
import { useWhisperStore } from '../stores/whisperStore';
import type { BackgroundDownloadInfo } from '../types';
import logger from '../utils/logger';
import { backgroundDownloadService } from './backgroundDownloadService';
import { ensureModelsDirExists, getModelFilePaths, isModelDownloaded, validateModelFile } from './whisperModelFiles';

const SPEECH_ID = 'whisper-';
const UNDER_WAY: readonly BackgroundDownloadInfo['status'][] = ['pending', 'running', 'retrying', 'paused', 'waiting_for_network'];

/** Move a finished file out of the downloader. False when the file is gone or not a model. */
async function install(modelId: string, row: BackgroundDownloadInfo): Promise<boolean> {
  const target = getModelFilePaths(modelId).find(path => path.endsWith(`/${row.fileName}`));
  if (!target) return false;
  try {
    await ensureModelsDirExists();
    await backgroundDownloadService.moveCompletedDownload(row.downloadId, target);
    await validateModelFile(target);
    return true;
  } catch (error) {
    logger.log(`[DL-SM] stt:${modelId} finished while the app was closed, not installed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

async function continueModel(modelId: string, rows: BackgroundDownloadInfo[]): Promise<void> {
  if (await isModelDownloaded(modelId)) return;
  const underWay = rows.filter(row => UNDER_WAY.includes(row.status));
  let installed = false;
  for (const row of rows.filter(r => r.status === 'completed')) installed = (await install(modelId, row)) || installed;
  if (!underWay.length && !installed) return;
  logger.log(`[DL-SM] stt:${modelId} continues after a restart, under way=${underWay.length} installed=${installed}`);
  await useWhisperStore.getState().downloadModel(modelId, underWay);
}

export async function continueSttDownloads(): Promise<void> {
  if (!backgroundDownloadService.isAvailable()) return;
  const byModel = new Map<string, BackgroundDownloadInfo[]>();
  for (const row of await backgroundDownloadService.getActiveDownloads()) {
    if (!row.modelId?.startsWith(SPEECH_ID)) continue;
    const modelId = row.modelId.slice(SPEECH_ID.length);
    byModel.set(modelId, [...(byModel.get(modelId) ?? []), row]);
  }
  if (!byModel.size) return;
  // The saved choice of speech model has to be here first, or it reads as "none chosen".
  const { persist } = useWhisperStore;
  if (!persist.hasHydrated()) await new Promise<void>(resolve => { persist.onFinishHydration(() => resolve()); });
  await Promise.all([...byModel].map(([modelId, rows]) => continueModel(modelId, rows)
    .catch(error => logger.error(`[DL-SM] stt:${modelId} could not continue after a restart:`, error))));
}
