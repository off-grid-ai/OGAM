import { resolveSDImagePack, resolveSDImageDownloadFiles } from './huggingFaceModelBrowser';
/** Standalone async image download handlers - no hooks. All download state flows through
 *  useDownloadStore via the stable image:<id> modelKey (single source of truth). */
import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { statFile } from '../utils/fileStat';
import { unzip } from 'react-native-zip-archive';
import { showAlert } from '../utils/alertState';
import { modelManager, hardwareService, backgroundDownloadService } from '../services';
import { resolveCoreMLModelDir, downloadCoreMLTokenizerFiles } from '../utils/coreMLModelUtils';
import { failureDetails, getUserFacingDownloadMessage } from '../utils/downloadErrors';
import { ONNXImageModel } from '../types';
import { useDownloadStore, isActiveStatus } from '../stores/downloadStore';
import { makeImageModelKey } from '../utils/modelKey';
import { ImageModelDescriptor, ImageDownloadDeps } from './imageModelDownloadTypes';
import { getQnnWarningMessage, showQnnWarningAlert } from './imageDownloadQnn';
import { ensureImageExtractionComplete, validateMultifileComplete } from './imageModelIntegrity';
export { validateMultifileComplete } from './imageModelIntegrity';
import logger from '../utils/logger';
import { queuedPlaceholderId, rememberStart } from './queuedStarts';

// ImageDownloadDeps now lives in ./types (so imageDownloadQnn can import it without cycling back
// here). Re-exported for existing importers.
export type { ImageDownloadDeps } from './imageModelDownloadTypes';

interface ImageMetadata {
  imageDownloadType: 'zip' | 'multifile';
  imageModelName: string;
  imageModelDescription: string;
  imageModelSize: number;
  imageModelStyle?: string;
  imageModelBackend?: 'mnn' | 'qnn' | 'coreml' | 'sd';
  imageModelRepo?: string;
  imageModelAttentionVariant?: string;
  imageModelDownloadUrl?: string;
  imageModelHuggingFaceFiles?: ImageModelDescriptor['huggingFaceFiles'];
  imageModelCoremlFiles?: { path: string; relativePath: string; size: number; downloadUrl: string }[];
}

type MultifileRuntime = {
  cancelled: boolean;
  paused: boolean;
  resumeWaiter?: () => void;
  currentDownloadId?: string;
};

const activeMultifileDownloads = new Map<string, MultifileRuntime>();
const USER_CANCELLED_ERROR = 'user_cancelled';

/** Zips this run of the app is moving and unpacking now. The Models tab finishes downloads a restart left behind;
 *  one still in this set is not left behind, and finishing it twice said "Download Failed: File not found". */
const finishingZips = new Set<string>();
export function isZipImageDownloadFinishing(modelId: string): boolean {
  return finishingZips.has(modelId);
}

export function isMultifileImageDownloadActive(modelId: string): boolean {
  return activeMultifileDownloads.has(modelId);
}

/** Build a synthetic downloadId for multi-file flows that don't go through WorkManager. */
function makeMultifileId(modelId: string): string {
  return `image-multi:${modelId}`;
}

function startMultifileRuntime(modelId: string): MultifileRuntime {
  const runtime: MultifileRuntime = { cancelled: false, paused: false };
  activeMultifileDownloads.set(modelId, runtime);
  return runtime;
}

function clearMultifileRuntime(modelId: string) {
  activeMultifileDownloads.delete(modelId);
}

function isCancelledError(error: unknown): boolean {
  // Local assertNotCancelled sentinel OR the cross-service `.cancelled` convention
  // backgroundDownloadService raises for a user-cancelled active/queued download.
  if (!(error instanceof Error)) return false;
  return error.message === USER_CANCELLED_ERROR
    || (error as Error & { cancelled?: boolean }).cancelled === true;
}

function assertNotCancelled(modelId: string, runtime: MultifileRuntime) {
  const stillVisible = !!useDownloadStore.getState().downloads[makeImageModelKey(modelId)];
  if (runtime.cancelled || !stillVisible) {
    runtime.cancelled = true;
    throw new Error(USER_CANCELLED_ERROR);
  }
}

function wireCurrentDownloadPromise(downloadIdPromise: Promise<string> | undefined, runtime: MultifileRuntime) {
  if (downloadIdPromise === undefined) return;
  downloadIdPromise.then((downloadId) => {
    runtime.currentDownloadId = downloadId;
    if (runtime.cancelled) {
      backgroundDownloadService.cancelDownload(downloadId).catch(() => {});
    } else if (runtime.paused) {
      backgroundDownloadService.pauseDownload(downloadId).catch(() => {});
    }
  }).catch(() => {});
}

export async function pauseSyntheticImageDownload(modelId: string): Promise<void> {
  const runtime = activeMultifileDownloads.get(modelId);
  if (!runtime || runtime.paused) return;
  runtime.paused = true;
  if (runtime.currentDownloadId) {
    try {
      await backgroundDownloadService.pauseDownload(runtime.currentDownloadId);
    } catch (error) {
      runtime.paused = false;
      throw error;
    }
  }
  useDownloadStore.getState().setStatus(makeMultifileId(modelId), 'paused');
}

export async function resumeSyntheticImageDownload(modelId: string): Promise<void> {
  const runtime = activeMultifileDownloads.get(modelId);
  if (!runtime || !runtime.paused) return;
  if (runtime.currentDownloadId) await backgroundDownloadService.resumeDownload(runtime.currentDownloadId);
  runtime.paused = false;
  useDownloadStore.getState().setStatus(makeMultifileId(modelId), 'pending');
  runtime.resumeWaiter?.();
  runtime.resumeWaiter = undefined;
  backgroundDownloadService.startProgressPolling();
}

async function waitWhilePaused(runtime: MultifileRuntime): Promise<void> {
  if (!runtime.paused) return;
  await new Promise<void>(resolve => { runtime.resumeWaiter = resolve; });
}

export async function cancelSyntheticImageDownload(modelId: string): Promise<void> {
  const runtime = activeMultifileDownloads.get(modelId);
  if (!runtime) return;
  runtime.cancelled = true;
  runtime.resumeWaiter?.();
  runtime.resumeWaiter = undefined;
  // Drop a part still waiting for a slot NOW — it has no native downloadId yet, so
  // cancelDownload can't reach it (else it promotes, briefly starts, then cancels).
  // The queue key is the part's modelId param, == makeImageModelKey(modelId).
  backgroundDownloadService.cancelQueued(makeImageModelKey(modelId));
  if (runtime.currentDownloadId) {
    await backgroundDownloadService.cancelDownload(runtime.currentDownloadId).catch(() => {});
  }
}

async function ensureDirectory(path: string): Promise<void> {
  if (!(await RNFS.exists(path))) await RNFS.mkdir(path);
}

async function cleanupImageModelDir(modelId: string): Promise<void> {
  try {
    const dir = `${modelManager.getImageModelsDirectory()}/${modelId}`;
    if (await RNFS.exists(dir)) await RNFS.unlink(dir);
  } catch {
    /* ignore cleanup errors */
  }
}

/** Keeps the part's own code (disk_full, a native network reason) so the row and the failure
 *  analytics say why; multifile_failed only when the error carries none. */
function setMultifileFailed(syntheticId: string, deps: ImageDownloadDeps, error: any): void {
  const message: string | undefined = error?.message;
  deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(message)));
  useDownloadStore.getState().setStatus(syntheticId, 'failed', {
    ...failureDetails(error, 'multifile_failed'),
    message: message || 'Multi-file download failed',
  });
}

type MultifileDownloadSpec = {
  relativePath: string;
  size: number;
  url: string;
  sha256?: string;
};

async function downloadSequentialFiles(opts: {
  modelInfo: ImageModelDescriptor;
  runtime: MultifileRuntime;
  syntheticId: string;
  modelDir: string;
  files: MultifileDownloadSpec[];
}): Promise<void> {
  const { modelInfo, runtime, syntheticId, modelDir, files } = opts;
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  let downloadedSize = 0;

  for (const file of files) {
    await waitWhilePaused(runtime);
    assertNotCancelled(modelInfo.id, runtime);
    const filePath = `${modelDir}/${file.relativePath}`;
    const fileDir = filePath.substring(0, filePath.lastIndexOf('/'));
    await ensureDirectory(fileDir);
    // Reuse a complete pinned part after a restart or device-to-device copy.
    // Size alone cannot distinguish a valid model from corrupted bytes.
    if (file.sha256 && (await statFile(filePath))?.size === file.size &&
        (await RNFS.hash(filePath, 'sha256')).toLowerCase() === file.sha256.toLowerCase()) {
      assertNotCancelled(modelInfo.id, runtime);
      downloadedSize += file.size;
      useDownloadStore.getState().updateProgress(syntheticId, downloadedSize, totalSize);
      continue;
    }

    const tempFileName = `${modelInfo.id}_${file.relativePath.replaceAll('/', '_')}`;
    const capturedDownloadedSize = downloadedSize;
    const { downloadIdPromise, promise } = backgroundDownloadService.downloadFileTo({
      params: { url: file.url, fileName: tempFileName, modelId: `image:${modelInfo.id}`, modelType: 'image', totalBytes: file.size, ...(file.sha256 ? { sha256: file.sha256 } : {}) },
      destPath: filePath,
      onProgress: (bytesDownloaded) => {
        if (runtime.cancelled || runtime.paused) return;
        const totalDownloaded = capturedDownloadedSize + bytesDownloaded;
        useDownloadStore.getState().updateProgress(syntheticId, totalDownloaded, totalSize);
      },
    });
    wireCurrentDownloadPromise(downloadIdPromise, runtime);
    await promise;
    runtime.currentDownloadId = undefined;
    await waitWhilePaused(runtime);
    assertNotCancelled(modelInfo.id, runtime);
    downloadedSize += file.size;
    useDownloadStore.getState().updateProgress(syntheticId, downloadedSize, totalSize);
  }
}

/** Remove the entry from the store. Use after register-and-notify or on error. */
function removeStoreEntry(modelId: string) {
  useDownloadStore.getState().remove(makeImageModelKey(modelId));
}

/** Build the registerable ONNXImageModel — one definition so the zip / on-disk /
 *  multifile branches can't drift. */
function buildImageModel(modelInfo: ImageModelDescriptor, modelPath: string): ONNXImageModel {
  return {
    id: modelInfo.id, name: modelInfo.name, description: modelInfo.description,
    modelPath, downloadedAt: new Date().toISOString(), size: modelInfo.size,
    style: modelInfo.style, backend: modelInfo.backend, attentionVariant: modelInfo.attentionVariant,
  };
}

/** Register a downloaded image model, make it the active one, then cleanup + alert. */
export async function registerAndNotify(
  deps: ImageDownloadDeps,
  opts: { imageModel: ONNXImageModel; modelName: string },
) {
  const { imageModel, modelName } = opts;
  await modelManager.addDownloadedImageModel(imageModel);
  deps.addDownloadedImageModel(imageModel);
  // A finished download is the image model you use next, the first one included: a person who had never made a
  // picture downloaded a model, asked for one, and was told "I can't draw" (28 Dec 2026).
  deps.setActiveImageModelId(imageModel.id);
  removeStoreEntry(imageModel.id);
  deps.setAlertState(showAlert(`${modelName} is ready`));
}

/** A zip-downloaded image model's archive name, which a failed unzip leaves for a retry to reuse. */
export function keptImageZipName(modelId: string): string {
  return `${modelId}.zip`;
}

/** Whether a zip left on the phone holds the whole download (its size is the catalog's). */
async function keptZipIsComplete(zipPath: string, expectedBytes: number): Promise<boolean> {
  try {
    if (!(await RNFS.exists(zipPath))) return false;
    const { size } = await RNFS.stat(zipPath);
    return expectedBytes > 0 ? Number(size) >= expectedBytes : Number(size) > 0;
  } catch {
    return false;
  }
}

/**
 * Unzip a downloaded image model, check every file arrived, and register it. A failure always clears
 * the half-made model folder (a partial unzip must never read as installed); the zip is kept when
 * `keepZipOnFailure`, so a retry processes it again instead of downloading it again.
 */
async function processDownloadedZip(opts: {
  zipPath: string;
  modelDir: string;
  modelInfo: ImageModelDescriptor;
  deps: ImageDownloadDeps;
  keepZipOnFailure: boolean;
}): Promise<void> {
  const { zipPath, modelDir, modelInfo, deps, keepZipOnFailure } = opts;
  try {
    if (!(await RNFS.exists(modelDir))) await RNFS.mkdir(modelDir);
    await RNFS.writeFile(`${modelDir}/_zip_name`, zipPath.split('/').pop() ?? '', 'utf8').catch(() => {});
    const t1 = Date.now();
    await unzip(zipPath, modelDir);
    logger.log(`[ImageDownload] unzip took ${Date.now() - t1}ms modelId=${modelInfo.id}`);
    // A partial unzip must NEVER be marked _ready (see ensureImageExtractionComplete).
    await ensureImageExtractionComplete({ backend: modelInfo.backend, modelDir, zipPath, modelId: modelInfo.id });
    const resolvedModelDir = modelInfo.backend === 'coreml' ? await resolveCoreMLModelDir(modelDir) : modelDir;
    await RNFS.writeFile(`${modelDir}/_ready`, '', 'utf8').catch(() => {});
    await RNFS.unlink(zipPath).catch(() => {});
    await registerAndNotify(deps, { imageModel: buildImageModel(modelInfo, resolvedModelDir), modelName: modelInfo.name });
  } catch (e) {
    if (!keepZipOnFailure) await RNFS.unlink(zipPath).catch(() => {});
    await RNFS.unlink(modelDir).catch(() => {});
    throw e;
  }
}

/** Add (or refuse-add) an image entry to the store. Returns true if a new entry was created. */
function addImageEntry(opts: {
  modelId: string;
  downloadId: string;
  fileName: string;
  totalBytes: number;
  metadata: ImageMetadata;
}): boolean {
  const { modelId, downloadId, fileName, totalBytes, metadata } = opts;
  const modelKey = makeImageModelKey(modelId);
  const existing = useDownloadStore.getState().downloads[modelKey];
  if (existing && (isActiveStatus(existing.status) || existing.status === 'paused')) return false;
  if (existing) {
    // Failed/etc. entry from a prior attempt - reuse logical record.
    useDownloadStore.getState().retryEntry(modelKey, downloadId);
    return true;
  }
  useDownloadStore.getState().add({
    modelKey,
    downloadId,
    modelId: `image:${modelId}`,
    fileName,
    quantization: '',
    modelType: 'image',
    status: 'pending',
    bytesDownloaded: 0,
    totalBytes,
    combinedTotalBytes: totalBytes,
    progress: 0,
    createdAt: Date.now(),
    metadataJson: JSON.stringify(metadata),
  });
  return true;
}

/** Wire complete + error listeners for a zip-style download. */
function wireZipListeners(
  ctx: { downloadId: string; modelId: string; deps: ImageDownloadDeps },
  onCompleteWork: () => Promise<void>,
) {
  const { downloadId, deps } = ctx;
  const unsubComplete = backgroundDownloadService.onComplete(downloadId, async () => {
    unsubComplete(); unsubError();
    try { await onCompleteWork(); } catch (e: any) {
      deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(e?.message || 'Failed to process model')));
      useDownloadStore.getState().setStatus(downloadId, 'failed', { ...failureDetails(e, 'extract_failed'), message: e?.message || 'Failed to process model' });
    }
  });
  const unsubError = backgroundDownloadService.onError(downloadId, (ev) => {
    unsubComplete(); unsubError();
    deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(ev.reason)));
    // useDownloads at app root has already routed this to setStatus('failed').
    // Keep the entry visible so the user can retry/remove. No removeStoreEntry here.
  });
}

/** HuggingFace multi-file download. Each file goes through downloadFileTo sequentially. */
export async function downloadHuggingFaceModel(
  modelInfo: ImageModelDescriptor,
  deps: ImageDownloadDeps,
): Promise<void> {
  if (!modelInfo.huggingFaceRepo || !modelInfo.huggingFaceFiles) {
    deps.setAlertState(showAlert('Error', 'Invalid HuggingFace model configuration'));
    return;
  }
  if (modelInfo.backend === 'sd') {
    try {
      const files = await resolveSDImageDownloadFiles(modelInfo.huggingFaceRepo, modelInfo.huggingFaceFiles);
      modelInfo = { ...modelInfo, huggingFaceFiles: files, size: files.reduce((sum, file) => sum + file.size, 0) };
    } catch (error) {
      deps.setAlertState(showAlert('Download unavailable', error instanceof Error ? error.message : 'Could not verify the image files.'));
      return;
    }
  }
  const syntheticId = makeMultifileId(modelInfo.id);
  const created = addImageEntry({
    modelId: modelInfo.id,
    downloadId: syntheticId,
    fileName: modelInfo.id,
    totalBytes: modelInfo.size,
    metadata: {
      imageDownloadType: 'multifile',
      imageModelName: modelInfo.name,
      imageModelDescription: modelInfo.description,
      imageModelSize: modelInfo.size,
      imageModelStyle: modelInfo.style,
      imageModelBackend: modelInfo.backend,
      imageModelRepo: modelInfo.huggingFaceRepo,
      imageModelHuggingFaceFiles: modelInfo.huggingFaceFiles,
    },
  });
  if (!created) return;
  const runtime = startMultifileRuntime(modelInfo.id);
  try {
    const imageModelsDir = modelManager.getImageModelsDirectory();
    const modelDir = `${imageModelsDir}/${modelInfo.id}`;
    await ensureDirectory(imageModelsDir);
    await ensureDirectory(modelDir);

    const files = modelInfo.huggingFaceFiles!.map((file) => ({
      relativePath: file.path,
      size: file.size,
      expectedSize: modelInfo.backend === 'sd' ? file.size : undefined,
      url: file.downloadUrl ?? `https://huggingface.co/${modelInfo.huggingFaceRepo}/resolve/main/${file.path}`,
      sha256: file.sha256,
    }));
    await downloadSequentialFiles({ modelInfo, runtime, syntheticId, modelDir, files });
    assertNotCancelled(modelInfo.id, runtime);
    await validateMultifileComplete(modelDir, files); // reject a silently-truncated part before registering
    if (modelInfo.backend === 'sd') await resolveSDImagePack(modelInfo.id, modelDir);
    useDownloadStore.getState().setProcessing(syntheticId);
    assertNotCancelled(modelInfo.id, runtime);
    await RNFS.writeFile(`${modelDir}/_ready`, '', 'utf8').catch(() => {});
    await registerAndNotify(deps, { imageModel: buildImageModel(modelInfo, modelDir), modelName: modelInfo.name });
  } catch (error: any) {
    if (isCancelledError(error)) {
      await cleanupImageModelDir(modelInfo.id);
      return;
    }
    setMultifileFailed(syntheticId, deps, error);
    await cleanupImageModelDir(modelInfo.id);
  } finally {
    clearMultifileRuntime(modelInfo.id);
  }
}

/** CoreML multi-file download (one file per blob in coremlFiles). */
async function downloadCoreMLMultiFile(
  modelInfo: ImageModelDescriptor,
  deps: ImageDownloadDeps,
): Promise<void> {
  if (!modelInfo.coremlFiles || modelInfo.coremlFiles.length === 0) return;

  const syntheticId = makeMultifileId(modelInfo.id);
  const created = addImageEntry({
    modelId: modelInfo.id,
    downloadId: syntheticId,
    fileName: modelInfo.id,
    totalBytes: modelInfo.size,
    metadata: {
      imageDownloadType: 'multifile',
      imageModelName: modelInfo.name,
      imageModelDescription: modelInfo.description,
      imageModelSize: modelInfo.size,
      imageModelStyle: modelInfo.style,
      imageModelBackend: modelInfo.backend,
      imageModelRepo: modelInfo.repo,
      imageModelAttentionVariant: modelInfo.attentionVariant,
      imageModelCoremlFiles: modelInfo.coremlFiles,
    },
  });
  if (!created) return;
  const runtime = startMultifileRuntime(modelInfo.id);

  try {
    const imageModelsDir = modelManager.getImageModelsDirectory();
    const modelDir = `${imageModelsDir}/${modelInfo.id}`;
    await ensureDirectory(imageModelsDir);
    await ensureDirectory(modelDir);

    const files = modelInfo.coremlFiles.map(f => ({ relativePath: f.relativePath, size: f.size, url: f.downloadUrl }));
    await downloadSequentialFiles({ modelInfo, runtime, syntheticId, modelDir, files });
    assertNotCancelled(modelInfo.id, runtime);
    await validateMultifileComplete(modelDir, files); // reject a silently-truncated part before registering
    useDownloadStore.getState().setProcessing(syntheticId);
    assertNotCancelled(modelInfo.id, runtime);
    await RNFS.writeFile(`${modelDir}/_ready`, '', 'utf8').catch(() => {});
    const resolvedModelDir = await resolveCoreMLModelDir(modelDir);
    await registerAndNotify(deps, { imageModel: buildImageModel(modelInfo, resolvedModelDir), modelName: modelInfo.name });
    if (modelInfo.repo) downloadCoreMLTokenizerFiles(resolvedModelDir, modelInfo.repo).catch(() => {});
  } catch (error: any) {
    await cleanupImageModelDir(modelInfo.id);
    if (isCancelledError(error)) return;
    deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(error?.message)));
    useDownloadStore.getState().setStatus(syntheticId, 'failed', {
      ...failureDetails(error, 'download_failed'),
      message: error?.message || 'CoreML download failed',
    });
  } finally {
    clearMultifileRuntime(modelInfo.id);
  }
}

/** Unzip a kept zip again, shown as a download row. A second failure on the same zip means the
 *  zip itself is bad: it is dropped, so the next retry downloads. */
async function processKeptZip(args: {
  modelInfo: ImageModelDescriptor; deps: ImageDownloadDeps; modelKey: string;
  zipPath: string; modelDir: string; fileName: string; metadata: ImageMetadata;
}): Promise<void> {
  const { modelInfo, deps, modelKey, zipPath, modelDir, fileName, metadata } = args;
  const localId = `local:${modelKey}`;
  if (!addImageEntry({ modelId: modelInfo.id, downloadId: localId, fileName, totalBytes: modelInfo.size, metadata })) return;
  useDownloadStore.getState().setProcessing(localId);
  try {
    await processDownloadedZip({ zipPath, modelDir, modelInfo, deps, keepZipOnFailure: false });
  } catch (e: any) {
    const message = e?.message || 'Failed to process model';
    deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(message)));
    useDownloadStore.getState().setStatus(localId, 'failed', { ...failureDetails(e, 'extract_failed'), message });
  }
}

/** The zip stays until its files are out, and they take up to 1.31 times its size (65 packs measured, Dec 2026). */
const ZIP_AND_CONTENTS = 2.35;

export async function proceedWithDownload(
  modelInfo: ImageModelDescriptor,
  deps: ImageDownloadDeps,
): Promise<void> {
  // Until a transfer exists (refused for space), the row has nothing to resume: Retry makes this
  // same start again, for every kind of image download below.
  rememberStart(makeImageModelKey(modelInfo.id), () => proceedWithDownload(modelInfo, deps));
  if (modelInfo.huggingFaceRepo && modelInfo.huggingFaceFiles) {
    await downloadHuggingFaceModel(modelInfo, deps);
    return;
  }
  if (modelInfo.coremlFiles && modelInfo.coremlFiles.length > 0) {
    await downloadCoreMLMultiFile(modelInfo, deps);
    return;
  }

  // Zip flow: native WorkManager downloads; useDownloads routes progress; we wire completion.
  const fileName = keptImageZipName(modelInfo.id);
  const metadata: ImageMetadata = {
    imageDownloadType: 'zip',
    imageModelName: modelInfo.name,
    imageModelDescription: modelInfo.description,
    imageModelSize: modelInfo.size,
    imageModelStyle: modelInfo.style,
    imageModelBackend: modelInfo.backend,
    imageModelAttentionVariant: modelInfo.attentionVariant,
    imageModelDownloadUrl: modelInfo.downloadUrl,
  };
  const modelKey = makeImageModelKey(modelInfo.id);
  const existing = useDownloadStore.getState().downloads[modelKey];
  if (existing && (isActiveStatus(existing.status) || existing.status === 'paused')) return;

  // Guard: if files already exist on disk, register without re-downloading.
  const imageModelsDir = modelManager.getImageModelsDirectory();
  const modelDir = `${imageModelsDir}/${modelInfo.id}`;
  if (await RNFS.exists(modelDir)) {
    const resolvedModelDir = modelInfo.backend === 'coreml' ? await resolveCoreMLModelDir(modelDir) : modelDir;
    logger.log(`[ImageDownload] proceedWithDownload zip - files exist on disk, registering directly modelId=${modelInfo.id}`);
    await registerAndNotify(deps, { imageModel: buildImageModel(modelInfo, resolvedModelDir), modelName: modelInfo.name });
    return;
  }

  // A zip a failed unzip left behind is already the whole download: process it again instead of
  // fetching it again ("fails during processing which for some reason requires a whole new
  // download", Play review on 0.0.122).
  const zipPath = `${imageModelsDir}/${fileName}`;
  if (await keptZipIsComplete(zipPath, modelInfo.size)) {
    await processKeptZip({ modelInfo, deps, modelKey, zipPath, modelDir, fileName, metadata });
    return;
  }

  // Publish a QUEUED row IMMEDIATELY, before awaiting the (slot-limited) native start (same
  // pattern as text) — else a queued image download has no store entry until a slot frees.
  const placeholderId = queuedPlaceholderId(modelKey); // reconciled to the real id on start
  const created = addImageEntry({
    modelId: modelInfo.id,
    downloadId: placeholderId,
    fileName,
    totalBytes: modelInfo.size,
    metadata,
  });
  if (!created) return; // an active entry already owns this key (coalesced double-tap)
  try {
    const downloadInfo = await backgroundDownloadService.startDownload({
      url: modelInfo.downloadUrl, fileName, modelId: `image:${modelInfo.id}`,
      modelKey,
      modelType: 'image',
      totalBytes: modelInfo.size,
      spaceNeededBytes: Math.ceil(modelInfo.size * ZIP_AND_CONTENTS),
      metadataJson: JSON.stringify(metadata),
    });
    // Reconcile the queued placeholder row to the real native downloadId so progress /
    // complete / error events (routed via downloadIdIndex) reach this entry.
    useDownloadStore.getState().retryEntry(modelKey, downloadInfo.downloadId);
    wireZipListeners({ downloadId: downloadInfo.downloadId, modelId: modelInfo.id, deps }, async () => {
      finishingZips.add(modelInfo.id);
      try {
        useDownloadStore.getState().setProcessing(downloadInfo.downloadId);
        if (!(await RNFS.exists(imageModelsDir))) await RNFS.mkdir(imageModelsDir);
        const t0 = Date.now();
        await backgroundDownloadService.moveCompletedDownload(downloadInfo.downloadId, zipPath);
        logger.log(`[ImageDownload] moveCompletedDownload took ${Date.now() - t0}ms modelId=${modelInfo.id}`);
        // The zip stays if unzipping fails (a full disk, the app closed mid-way), so a retry reuses it.
        await processDownloadedZip({ zipPath, modelDir, modelInfo, deps, keepZipOnFailure: true });
      } finally {
        finishingZips.delete(modelInfo.id);
      }
    });
    backgroundDownloadService.startProgressPolling();
  } catch (error: any) {
    // Cancelled while still queued (no slot) rejects with `.cancelled` — a user
    // cancellation, not a failure: drop the placeholder row quietly.
    if (isCancelledError(error)) {
      removeStoreEntry(modelInfo.id);
      return;
    }
    // Native start failed: fail the placeholder row so the card/Manager offer retry.
    useDownloadStore.getState().setStatus(placeholderId, 'failed', { ...failureDetails(error, 'download_failed'), message: error?.message || 'Download failed' });
    deps.setAlertState(showAlert('Download Failed', getUserFacingDownloadMessage(error?.message)));
  }
}

export async function handleDownloadImageModel(
  modelInfo: ImageModelDescriptor,
  deps: ImageDownloadDeps,
): Promise<void> {
  if (modelInfo.backend === 'qnn' && Platform.OS === 'android') {
    const socInfo = await hardwareService.getSoCInfo();
    const warningMessage = getQnnWarningMessage(modelInfo, socInfo);
    if (warningMessage) {
      showQnnWarningAlert({
        warningMessage,
        hasNPU: socInfo.hasNPU,
        modelInfo,
        onDownloadAnyway: () => {
          proceedWithDownload(modelInfo, deps).catch(() => {});
        },
      }, deps);
      return;
    }
  }
  await proceedWithDownload(modelInfo, deps);
}
