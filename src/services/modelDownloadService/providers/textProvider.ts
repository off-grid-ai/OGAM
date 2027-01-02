/**
 * Text (GGUF) download provider. Wraps the proven text bridge — modelManager +
 * backgroundDownloadService + downloadStore + appStore — under the uniform
 * contract. All calls are service-level (no UI import), so retry lives here
 * cleanly (text retry never needed an alert; only image does).
 *
 * resumable: Android only (WorkManager persists across app-kill; iOS foreground
 * URLSession dies). The native bytes can't resume on iOS, so reconcile() re-queues an
 * interrupted download (re-issues it through the same concurrency cap) rather than
 * leaving it failed for the user to retry by hand. The gap is the `resumable` flag,
 * not a Platform.OS branch in callers.
 */
import { Platform } from 'react-native';
import { modelManager } from '../../modelManager';
import { activeModelService } from '../../activeModelService';
import { savedFileFacts } from '../../modelManager/savedFileFacts';
import { backgroundDownloadService } from '../../backgroundDownloadService';
import { huggingFaceService } from '../../huggingface';
import { buildCuratedLiteRTUrl, getCuratedLiteRTEntry, LITERT_PARENT_ID } from '../../curatedLiteRTRegistry';
import { hardwareService } from '../../hardware';
import { useAppStore } from '../../../stores';
import { useDownloadStore, isActiveStatus, DownloadEntry } from '../../../stores/downloadStore';
import { jobBytesDownloaded } from '../../../utils/downloadStatus';
import logger from '../../../utils/logger';
import { failureDetails } from '../../../utils/downloadErrors';
import { mapStoreStatus } from '../storeStatus';
import { uniformDownloadId } from '../uniformId';
import { selectArrivedChatModel, startModelDownload } from '../../startModelDownload';
import { restartNeverStarted } from '../../queuedStarts';
import type { DownloadParams } from '../../backgroundDownloadTypes';
import type { ModelFile } from '../../../types';
import type { DownloadProvider, ModelDownload } from '../types';

const TEXT_CAPABILITIES = {
  cancel: true,
  retry: true,
  remove: true,
  resumable: Platform.OS === 'android',
  determinateProgress: true,
} as const;

// The text uniform id is text:<modelKey> (modelKey = repo/file), the same identity the
// finished model carries — so an in-flight row and its completed model resolve to ONE id.
const keyOf = (id: string): string => id.replace(/^text:/, '');
const textEntries = (): DownloadEntry[] =>
  Object.values(useDownloadStore.getState().downloads).filter(e => e.modelType === 'text');
const findEntry = (modelKey: string): DownloadEntry | undefined =>
  textEntries().find(e => e.modelKey === modelKey);

/** Re-issue a download the phone has nothing to resume: iOS (foreground URLSession can't
 *  resume), or Android once its downloader let go of the record. A file that is already whole
 *  is kept, not downloaded again. It flows through startDownload's 3-slot cap (queued if full). Shared by
 *  retry (one model) and reconcile (every interrupted model on relaunch). */
/** The weights' size and, for a split model, the parts saved with its download (whose sum is the
 *  model's size); a single file keeps the size it was saved with. */
function weightsFrom(meta: Record<string, any> | null, savedSize: number): Pick<ModelFile, 'parts' | 'size'> {
  const parts = meta?.parts as ModelFile['parts'];
  return parts?.length ? { parts, size: parts.reduce((total, part) => total + part.size, 0) } : { size: savedSize };
}

/** Where a restarted download gets its file. The LiteRT builds share one parent id that is no Hugging Face repo,
 *  so theirs comes from the list: built from the id, every retry on an iPhone failed (2026-12-29). */
function weightsUrl(entry: DownloadEntry, meta: Record<string, any> | null): string {
  if (typeof meta?.downloadUrl === 'string') return meta.downloadUrl;
  const curated = entry.modelId === LITERT_PARENT_ID ? getCuratedLiteRTEntry(entry.fileName) : undefined;
  return curated ? buildCuratedLiteRTUrl(curated) : huggingFaceService.getDownloadUrl(entry.modelId, entry.fileName);
}

async function restartTextDownload(entry: DownloadEntry): Promise<void> {
  const chooseOnArrival = mayChooseOnArrival();
  const meta = entry.metadataJson ? safeJson(entry.metadataJson) : null;
  // After a relaunch the row has these only in the details saved with the download.
  const mmProjName = entry.mmProjFileName ?? meta?.mmProjFileName;
  const mmProjSize = entry.mmProjFileSize ?? meta?.mmProjFileSize;
  const mmProjFile = mmProjName && mmProjSize && meta?.mmProjDownloadUrl
    ? { name: mmProjName, size: mmProjSize, downloadUrl: meta.mmProjDownloadUrl }
    : undefined;
  const file = {
    name: entry.fileName, quantization: entry.quantization,
    downloadUrl: weightsUrl(entry, meta),
    ...(mmProjFile ? { mmProjFile } : {}),
    ...weightsFrom(meta, entry.totalBytes),
    ...savedFileFacts(meta),
  };
  // Immediate feedback: mark the entry queued so its card shows "queued" instead of staying "failed"
  // while the re-issued download waits for a free concurrency slot (device 2026-07-15: a retried item
  // stuck behind the 3-download cap looked like retry did nothing). No-op if the store entry lost its
  // downloadId; the re-issue below still restores it.
  if (entry.downloadId) useDownloadStore.getState().setStatus(entry.downloadId, 'pending');
  let info;
  try {
    info = await modelManager.downloadModelBackground(entry.modelId, file);
  } catch (error) {
    // Refused before it began (no space): the row says so instead of waiting for a start that never comes.
    const row = useDownloadStore.getState().downloads[entry.modelKey];
    if (row?.downloadId === entry.downloadId && row.status === 'pending' && !(error as { cancelled?: boolean }).cancelled) {
      useDownloadStore.getState().setStatus(entry.downloadId, 'failed', failureDetails(error as Error));
    }
    throw error;
  }
  reattach(info.downloadId, chooseOnArrival, entry.modelKey);
}

/** Whether a download starting now may choose the model it brings: only when no chat model is chosen
 *  as it starts, as startModelDownload decides. Unloading a model while it downloads is not undone. */
const mayChooseOnArrival = (): boolean => useAppStore.getState().activeModelId === null;

/** The projector a "Download again" kept on the phone goes back on the model that arrived. */
async function linkKeptProjector(modelKey: string): Promise<void> {
  const saved = useDownloadStore.getState().downloads[modelKey]?.metadataJson;
  const name = saved ? safeJson(saved)?.keptProjectorFileName : undefined;
  if (typeof name !== 'string') return;
  await modelManager.saveModelWithMmproj(modelKey, `${modelManager.getModelsDirectory()}/${name}`)
    .catch(err => logger.error('[DL-SM] kept projector not linked', err));
}

/** Its transfer is done and only saving it failed (a full phone): the bytes are here, so Retry saves them. */
const arrivedButNotSaved = async (downloadId: string): Promise<boolean> =>
  (await backgroundDownloadService.getActiveDownloads()).some(row => row.downloadId === downloadId && row.status === 'completed');

/** Re-attach the finalizer to a retried text download (move+register+persist on
 *  complete, mark failed on error) — the same recovery the manager used. */
function reattach(downloadId: string, chooseOnArrival: boolean, ofModel = ''): void {
  modelManager.watchDownload(
    downloadId,
    async () => {
      // A file that was already whole never became a download with an id of its own.
      const modelKey = useDownloadStore.getState().downloadIdIndex[downloadId] ?? ofModel;
      await linkKeptProjector(modelKey);
      const models = await modelManager.getDownloadedModels();
      useAppStore.getState().setDownloadedModels(models);
      // A retried model arrives as a first download does: chosen when no chat model is, so the
      // messages that waited for it go. Before, the chat said "No Model Selected" and they never went.
      const arrived = models.find(model => model.id === modelKey);
      if (arrived && chooseOnArrival) selectArrivedChatModel(arrived);
      if (modelKey) useDownloadStore.getState().remove(modelKey);
    },
    (error: Error) => {
      useDownloadStore.getState().setStatus(downloadId, 'failed', failureDetails(error));
    },
  );
}

/**
 * Follow every chat model download the phone kept while the app was closed, to its end: one still running, and one
 * that finished, which becomes a model now. Runs at every start and every return to the app. Each arrives as a
 * download that was watched all along does: the first chat model is the one in use, so a question kept over the
 * restart goes.
 */
export async function reattachTextDownloads(): Promise<void> {
  const downloadIds = await modelManager.restoreInProgressDownloads();
  modelManager.startBackgroundDownloadPolling();
  const chooseOnArrival = mayChooseOnArrival();
  downloadIds.forEach(downloadId => reattach(downloadId, chooseOnArrival));
}

export const textProvider: DownloadProvider = {
  modelType: 'text',

  async start(request): Promise<void> {
    if (request.modelType !== 'text') throw new Error('Invalid text download request');
    await startModelDownload(request.modelId, request.file, {
      autoSelectIfEmpty: true,
    });
  },

  async list(): Promise<ModelDownload[]> {
    const out: ModelDownload[] = [];
    for (const e of textEntries()) {
      out.push({
        id: uniformDownloadId('text', e.modelKey), modelType: 'text', name: e.fileName || e.modelId,
        sizeBytes: e.combinedTotalBytes || e.totalBytes,
        bytesDownloaded: jobBytesDownloaded(e),
        progress: e.progress, status: mapStoreStatus(e.status),
        capabilities: { ...TEXT_CAPABILITIES, pause: isActiveStatus(e.status) && e.status !== 'processing', resume: e.status === 'paused' }, error: e.errorMessage,
      });
    }
    const inflight = new Set(out.map(d => d.id));
    for (const m of useAppStore.getState().downloadedModels) {
      const id = uniformDownloadId('text', m.id);
      if (inflight.has(id)) continue;
      const size = hardwareService.getModelTotalSize(m);
      out.push({
        id, modelType: 'text', name: m.fileName, sizeBytes: size, bytesDownloaded: size,
        progress: 1, status: 'completed', capabilities: TEXT_CAPABILITIES, filePath: m.filePath,
      });
    }
    return out;
  },

  async pause(id: string): Promise<void> {
    const entry = findEntry(keyOf(id));
    if (!entry) return;
    await backgroundDownloadService.pauseDownload(entry.downloadId);
    useDownloadStore.getState().setStatus(entry.downloadId, 'paused');
    if (entry.mmProjDownloadId && isActiveStatus(entry.mmProjStatus ?? 'completed')) {
      await backgroundDownloadService.pauseDownload(entry.mmProjDownloadId);
      useDownloadStore.getState().setStatus(entry.mmProjDownloadId, 'paused');
    }
  },

  async resume(id: string): Promise<void> {
    const entry = findEntry(keyOf(id));
    if (!entry) return;
    // Waiting for a tap (the first model on mobile data, or after Skip): nothing to resume, so it starts.
    if (await restartNeverStarted(entry)) return;
    await backgroundDownloadService.resumeDownload(entry.downloadId);
    useDownloadStore.getState().setStatus(entry.downloadId, 'running');
    if (entry.mmProjDownloadId && entry.mmProjStatus === 'paused') {
      await backgroundDownloadService.resumeDownload(entry.mmProjDownloadId);
      useDownloadStore.getState().setStatus(entry.mmProjDownloadId, 'running');
    }
    backgroundDownloadService.startProgressPolling();
  },

  async cancel(id: string): Promise<void> {
    const entry = findEntry(keyOf(id));
    if (!entry) return;
    await modelManager.cancelBackgroundDownload(entry.downloadId)
      .catch(err => logger.log(`[DL-SM] ${id} cancel: native cancel failed err=${msg(err)}`));
    if (entry.mmProjDownloadId) await modelManager.cancelBackgroundDownload(entry.mmProjDownloadId)
      .catch(err => logger.log(`[DL-SM] ${id} cancel: mmproj native cancel failed err=${msg(err)}`));
    useDownloadStore.getState().remove(entry.modelKey);
  },

  async retry(id: string): Promise<void> {
    const entry = findEntry(keyOf(id));
    if (!entry) return;
    // Never reached the downloader (refused for space): nothing to resume, so it starts again.
    if (await restartNeverStarted(entry)) return;
    if (entry.errorCode === 'files_missing') {
      // The downloader finished this one and its file is gone or cut short: nothing to resume or save.
      await backgroundDownloadService.purgeNativeRecord(entry.downloadId);
      await restartTextDownload(entry);
      backgroundDownloadService.startProgressPolling();
      return;
    }
    if (entry.downloadId && (entry.errorCode === 'finalize_failed' || await arrivedButNotSaved(entry.downloadId))) {
      // The download finished and saving it failed: save it again from the bytes on disk. The native
      // row is completed, so a native retry refused it and the person had to download it all again.
      useDownloadStore.getState().setStatus(entry.downloadId, 'processing');
      reattach(entry.downloadId, mayChooseOnArrival());
      return;
    }
    if (Platform.OS === 'android') {
      // Android resumes the existing WorkManager job in place, so it genuinely needs the live
      // downloadId to reattach to.
      if (!entry.downloadId) return;
      const chooseOnArrival = mayChooseOnArrival();
      useDownloadStore.getState().setStatus(entry.downloadId, 'pending');
      try {
        await backgroundDownloadService.retryDownload(entry.downloadId);
      } catch (error) {
        if (/not found/i.test(msg(error))) {
          // It finished or was let go of while the app was closed: there is no record to resume.
          logger.log(`[DL-SM] ${id} retry: no native row → starting again`);
          await restartTextDownload(entry);
          backgroundDownloadService.startProgressPolling();
          return;
        }
        useDownloadStore.getState().setStatus(entry.downloadId, 'failed', failureDetails(error as Error));
        throw error;
      }
      if (entry.mmProjDownloadId && entry.mmProjStatus === 'failed') {
        useDownloadStore.getState().setStatus(entry.mmProjDownloadId, 'pending');
        await backgroundDownloadService.retryDownload(entry.mmProjDownloadId).catch(() => {});
        modelManager.resetMmProjForRetry(entry.downloadId);
      }
      // One that had failed before the app was opened is not followed: without this its end is heard by nobody, and
      // the whole file waits for the next start (emulator, 2 Jan 2027). One that is followed stays as it is.
      await modelManager.restoreInProgressDownloads();
      reattach(entry.downloadId, chooseOnArrival);
    } else {
      // iOS re-issues from scratch (foreground URLSession can't resume) — it rebuilds the download
      // from the entry's metadata and does NOT need a downloadId. A failed/rehydrated entry can lose
      // its downloadId (device 2026-07-15: an app-kill mid-download cleared the store's downloadId
      // while the native row kept it), so gating iOS retry on downloadId made every retry a silent
      // no-op. Require only that the entry exists.
      await restartTextDownload(entry);
    }
    backgroundDownloadService.startProgressPolling();
  },

  async remove(id: string): Promise<void> {
    // keyOf(id) is the modelKey, which for a completed model IS its model.id — so both
    // deleteModel and removeDownloadedModel receive the right identity.
    const key = keyOf(id);
    const entry = findEntry(key);
    if (entry) {
      await modelManager.cancelBackgroundDownload(entry.downloadId)
        .catch(err => logger.log(`[DL-SM] ${id} remove: native cancel failed err=${msg(err)}`));
      // Cancel the mmproj sidecar too (mirrors cancel()) — otherwise removing an in-flight
      // vision download orphans the mmproj transfer: it keeps occupying a concurrency slot
      // (never released) and its terminal event has no listener left.
      if (entry.mmProjDownloadId) await modelManager.cancelBackgroundDownload(entry.mmProjDownloadId)
        .catch(err => logger.log(`[DL-SM] ${id} remove: mmproj native cancel failed err=${msg(err)}`));
      useDownloadStore.getState().remove(entry.modelKey);
    }
    // A loaded model keeps its file open: deleted under it, the phone gets back neither the memory nor the
    // space until something else loads (emulator, 2027-01-02: 2 GB of memory and 1.2 GB of disk).
    const { activeModelId, loadedTextModelId } = useAppStore.getState();
    if (key === loadedTextModelId || key === activeModelId) {
      await activeModelService.unloadTextModel(!!activeModelId && key !== activeModelId)
        .catch(err => logger.log(`[DL-SM] ${id} remove: unload failed err=${msg(err)}`));
    }
    // Disk is the first durable owner. Do not remove the registry row when deletion fails: doing so
    // makes the UI claim success while startup discovery registers the same bytes again.
    await modelManager.deleteModel(key);
    useAppStore.getState().removeDownloadedModel(key);
  },

  subscribe(onChange: () => void): () => void {
    return useDownloadStore.subscribe(onChange);
  },

  async reissue(params: DownloadParams): Promise<void> {
    // Reconstruct the text ModelFile from the persisted params and replay the SAME start the UI
    // uses (startModelDownload → pending store row + completion watch). The queued item never had a
    // native row, so this is the only way it re-enters the store and auto-starts as a slot frees.
    const meta = params.metadataJson ? safeJson(params.metadataJson) : null;
    const mmProjFile = meta?.mmProjFileName && meta?.mmProjDownloadUrl
      ? { name: meta.mmProjFileName, size: meta.mmProjFileSize ?? (params.combinedTotalBytes && params.totalBytes ? params.combinedTotalBytes - params.totalBytes : 0), downloadUrl: meta.mmProjDownloadUrl }
      : undefined;
    const file = {
      name: params.fileName,
      quantization: params.quantization ?? 'Unknown',
      downloadUrl: params.url,
      sha256: params.sha256,
      ...(mmProjFile ? { mmProjFile } : {}),
      ...weightsFrom(meta, params.totalBytes ?? 0),
    };
    await startModelDownload(params.modelId, file, {
      autoSelectIfEmpty: true,
    });
  },

  async reconcile(): Promise<void> {
    if (Platform.OS === 'android') return; // WorkManager resumes — nothing to strand
    const store = useDownloadStore.getState();
    const registered = new Set(useAppStore.getState().downloadedModels.map(m => m.id));
    for (const e of textEntries()) {
      if (!isActiveStatus(e.status)) continue;
      if (e.status === 'processing') continue; // It arrived and is being saved (reattachTextDownloads).
      if (registered.has(e.modelKey)) {
        // Already on disk — this in-flight row is stale (a re-start of a completed
        // model). Compare by modelKey: downloadedModels are keyed by model.id which IS
        // the modelKey (repo/file); comparing the bare repo (e.modelId) never matched, so
        // this dedup silently never fired and left both an Active and a Downloaded entry.
        logger.log(`[DL-SM] text:${e.modelKey} reconcile: already downloaded → dropping stale row`);
        store.remove(e.modelKey);
        continue;
      }
      // iOS foreground downloads die on app-kill and can't resume — but the user
      // shouldn't have to tap retry on each. Re-queue: mark 'pending' (→ 'queued'
      // in the service vocabulary) and re-issue through the SAME 3-slot cap a normal
      // start uses, so they auto-resume up to 3 and the rest wait their turn.
      logger.log(`[DL-SM] text:${e.modelId} reconcile: interrupted → re-queued`);
      store.setStatus(e.downloadId, 'pending');
      // Fire-and-forget: awaiting would block launch behind the cap; the queue drains
      // them. A failure to re-issue is logged, not silently dropped.
      restartTextDownload(e).catch(err =>
        logger.log(`[DL-SM] text:${e.modelId} reconcile: re-queue failed err=${msg(err)}`));
    }
  },
};

function safeJson(s: string): any {
  try { return JSON.parse(s); } catch { return null; }
}
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
