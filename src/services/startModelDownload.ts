import { isClassifierModel } from './classifierModel';
import { modelManager } from './modelManager';
import RNFS from 'react-native-fs';
import { mtpHeadForPrimaryFile } from '@offgrid/models';
import { mmProjLocalName, downloadCompanionFile } from './modelManager/download';
import { backgroundDownloadService } from './backgroundDownloadService';
import { useDownloadStore, isActiveStatus } from '../stores/downloadStore';
import { useAppStore } from '../stores';
import { activeModelService } from './activeModelService';
import { makeModelKey } from '../utils/modelKey';
import { statFile } from '../utils/fileStat';
import { failureDetails } from '../utils/downloadErrors';
import { queuedPlaceholderId, rememberStart } from './queuedStarts';
import type { ModelFile, DownloadedModel } from '../types';


type CompanionFile = { name: string; url: string; sizeBytes: number; sha256?: string };

/** The job's files besides the weights and their vision projector: a split model's later parts and
 *  the model's separately published MTP head. */
function companionFiles(file: ModelFile): CompanionFile[] {
  const parts = (file.parts ?? []).slice(1).map(part => ({
    name: part.name, url: part.downloadUrl, sizeBytes: part.size, ...(part.sha256 ? { sha256: part.sha256 } : {}),
  }));
  const head = mtpHeadForPrimaryFile(file.name);
  return head ? [...parts, head] : parts;
}

async function onDisk(path: string, sizeBytes: number): Promise<boolean> {
  return (await RNFS.exists(path)) && (await statFile(path))?.size === sizeBytes;
}

/**
 * Fetch the job's other files before its weights, one after another, counting their bytes toward the
 * model's one progress bar. A file already on disk is not fetched again. Removing the row (cancel)
 * stops the transfer under way. Rejects when a file fails, so the model never registers incomplete.
 */
async function fetchCompanions(modelId: string, modelKey: string, companions: CompanionFile[], wifiOnly?: boolean): Promise<void> {
  if (companions.length === 0) return;
  const dir = modelManager.getModelsDirectory();
  const present = await Promise.all(companions.map(c => onDisk(`${dir}/${c.name}`, c.sizeBytes)));
  let done = companions.reduce((total, c, i) => total + (present[i] ? c.sizeBytes : 0), 0);
  useDownloadStore.getState().setCompanionBytes(modelKey, done);
  for (const companion of companions.filter((_, i) => !present[i])) {
    const localPath = `${dir}/${companion.name}`;
    if (!useDownloadStore.getState().downloads[modelKey]) throw Object.assign(new Error('cancelled'), { cancelled: true });
    let transferId: string | undefined;
    const stopWatching = useDownloadStore.subscribe(state => {
      if (!state.downloads[modelKey] && transferId) backgroundDownloadService.cancelDownload(transferId).catch(() => {});
    });
    try {
      // One transfer at a time on purpose: the bar fills in order and the job holds one download slot.
      await downloadCompanionFile({ // NOSONAR
        modelId,
        file: companion,
        localPath,
        wifiOnly,
        onDownloadIdReady: id => { transferId = id; },
        onBytes: bytes => useDownloadStore.getState().setCompanionBytes(modelKey, done + bytes),
      });
    } finally {
      stopWatching();
    }
    done += companion.sizeBytes;
    useDownloadStore.getState().setCompanionBytes(modelKey, done);
  }
}

/**
 * A chat model that just arrived (a download, or a model pack that came with the app) becomes the chat
 * model only when none is chosen: your last pick if it is still here, else the one that arrived. The
 * intent classifier is never made the chat model. Messages waiting in the queue go once it is chosen.
 */
export function selectArrivedChatModel(model: DownloadedModel): void {
  const app = useAppStore.getState();
  if (app.activeModelId !== null || isClassifierModel(model.id, app.settings.classifierModelId)) return;
  // The first entry of the list could be any older file, the intent classifier included.
  const selected =
    app.downloadedModels.find(item => item.id === app.lastTextModelId) ??
    app.downloadedModels.find(item => item.id === model.id);
  if (selected) activeModelService.selectTextModel(selected.id);
}

export interface StartModelDownloadOpts {
  /** Select a downloaded user model when the download began without a selection.
   * Hidden support-model downloads leave this off. */
  autoSelectIfEmpty?: boolean;
  /** Screen-specific UI to run AFTER the model is registered (e.g. a success or
   *  vision-repair alert). The standard register + clear has already happened. */
  onRegistered?: (model: DownloadedModel) => void;
  /** Screen-specific error UI (e.g. an alert). The in-flight entry's 'failed' status
   *  is already set when this fires. */
  onError?: (error: Error) => void;
  /** This download replaces a model that is already gone, so when one of its other files fails the row stays,
   *  with Retry: without it the person would have neither the model nor a way to get it back. */
  keepFailedRow?: boolean;
}

/**
 * THE single entry point to start a model download — shared by the Models screen
 * (useTextModels) and the onboarding ModelDownloadScreen so both use the IDENTICAL
 * mechanism instead of two near-duplicate handlers:
 *   duplicate-start guard → modelManager.downloadModelBackground → watchDownload →
 *   register the model (appStore) + clear the in-flight store entry.
 * Each screen owns only its presentation, via onRegistered / onError. The underlying
 * pipeline (backgroundDownloadService, downloadStore progress, mmproj sidecar) was
 * already shared; this collapses the last duplicated wrapper around it.
 */
export async function startModelDownload(
  modelId: string,
  file: ModelFile,
  opts: StartModelDownloadOpts = {},
): Promise<void> {
  // Capture this before the asynchronous download starts. If the user had a
  // selection and explicitly unloads it while this download runs, completion
  // must not replace that decision.
  const mayAutoSelect =
    opts.autoSelectIfEmpty === true &&
    useAppStore.getState().activeModelId === null;
  const modelKey = makeModelKey(modelId, file.name);
  // Duplicate-start guard: a download already active for this logical file (rapid
  // double-tap, race after retry) is a no-op. add() also enforces this; checking
  // up-front avoids the unnecessary native call.
  const existing = useDownloadStore.getState().downloads[modelKey];
  if (existing && isActiveStatus(existing.status)) return;
  // One tap downloads everything the model needs: every part of a split model, its vision projector
  // and its MTP head, on one progress bar.
  const companions = companionFiles(file);
  // Refused before the native start (no space), the row has nothing to resume: Retry makes this
  // same start again.
  rememberStart(modelKey, () => startModelDownload(modelId, file, opts));

  // Publish a QUEUED row to the store IMMEDIATELY, before starting the (possibly
  // slot-limited) native download. Without this, a queued download had no store entry
  // at all until a concurrency slot freed up — so the Models/onboarding screens (which
  // read the store) showed nothing, and this very guard missed a second tap while
  // queued (letting the same model enqueue twice). The store is the single source of
  // truth all screens read; download.ts reconciles this placeholder id to the real
  // native downloadId via retryEntry once the start begins.
  // A Cancel of that row before the start reaches the download queue must still win.
  backgroundDownloadService.expectStart(modelKey);
  useDownloadStore.getState().add({
    modelKey,
    downloadId: queuedPlaceholderId(modelKey),
    modelId,
    fileName: file.name,
    quantization: file.quantization,
    modelType: 'text',
    status: 'pending',
    bytesDownloaded: 0,
    totalBytes: file.size,
    // A split model's size is already every part's; the MTP head is the one file it does not count.
    combinedTotalBytes: file.size + (file.mmProjFile?.size ?? 0) + (mtpHeadForPrimaryFile(file.name)?.sizeBytes ?? 0),
    progress: 0,
    createdAt: Date.now(),
    ...(file.mmProjFile && {
      mmProjFileName: mmProjLocalName(file.name, file.mmProjFile.name),
      mmProjFileSize: file.mmProjFile.size,
    }),
  });

  // Until the real native start begins, the failure target is the queued placeholder row.
  let currentDownloadId: string | undefined = queuedPlaceholderId(modelKey);
  const fail = (err: Error) => {
    // You cancelled it (here or in the download manager): the row goes, with no "Download Failed".
    if ((err as Error & { cancelled?: boolean }).cancelled) {
      // Only this attempt's row: a late cancel of an earlier attempt must not take a newer download away.
      if (useDownloadStore.getState().downloads[modelKey]?.downloadId === currentDownloadId) {
        useDownloadStore.getState().remove(modelKey);
      }
      return;
    }
    if (currentDownloadId) {
      // Keep the error's code (disk_full from the space check): without it every refusal read as
      // a bare "error" in the numbers and in the row's message.
      useDownloadStore.getState().setStatus(currentDownloadId, 'failed', failureDetails(err));
    }
    opts.onError?.(err);
  };

  try {
    await fetchCompanions(modelId, modelKey, companions, file.wifiOnly);
  } catch (e) {
    // Cancelled (the row is gone) stops quietly. A failed file clears the row and says so; the next
    // tap fetches only what is still missing.
    const cancelled = (e as Error & { cancelled?: boolean }).cancelled || !useDownloadStore.getState().downloads[modelKey];
    // A failure is recorded first (with its code, disk_full from the space check), then the row clears.
    if (!cancelled) fail(e as Error);
    if (cancelled || !opts.keepFailedRow) useDownloadStore.getState().remove(modelKey);
    return;
  }

  try {
    // downloadModelBackground writes the row + adds the store entry synchronously
    // after start (add for new, retryEntry for an existing failed one — including the
    // queued placeholder row added above, whose id it reconciles to the real one).
    const info = await modelManager.downloadModelBackground(modelId, file);
    currentDownloadId = info.downloadId;
    modelManager.watchDownload(info.downloadId, (model: DownloadedModel) => {
      // Standard completion: register + clear the in-flight entry so the UI reads
      // "downloaded" from downloadedModels, not a lingering 100% store entry.
      useAppStore.getState().addDownloadedModel(model);
      if (mayAutoSelect) selectArrivedChatModel(model);
      useDownloadStore.getState().remove(modelKey);
      opts.onRegistered?.(model);
    }, fail);
  } catch (e) {
    // A start cancelled while still queued (no slot yet) rejects with `.cancelled` — it
    // is not an error, so drop the queued placeholder row and clean up quietly.
    if ((e as Error & { cancelled?: boolean })?.cancelled) {
      useDownloadStore.getState().remove(modelKey);
      return;
    }
    fail(e as Error);
  }
}
