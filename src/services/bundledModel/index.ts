/**
 * The bundled chat model on its way: Play's AI packs land it on the phone right after install, so the
 * first chat need not wait for a model chosen and downloaded later (first reply within 7 days: 35%).
 *
 * While the packs download, the model shows as one download row, the same row the regular downloader
 * would publish (same model key). So the chat opens at once with the model on its way
 * (arrivingChatModel), onboarding sees a chat model coming, and the regular downloader's duplicate guard
 * starts no second copy. When the packs arrive, their files come into the models folder (a rename on
 * Android; a copy out of the system's storage on iOS) and the model registers and is chosen exactly as a finished download is
 * (startModelDownload). A pack that fails is asked for once more; if it fails again, the regular download
 * takes over by itself on Wi-Fi, and by Retry on mobile data (1.5 GB may cost the person money). With no packs at all, a fresh install runs that regular download of the same model at once, on Wi-Fi.
 *
 * With no internet nothing is asked of Play or the downloader: the row says it waits, and everything above
 * starts once the phone is online, on a later launch too.
 *
 * It waits for a tap instead ("held") when that download would run on mobile data, and when the person
 * skips setup: the row stays, paused, and the chat and setup offer it with its size.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import { useAppStore } from '../../stores';
import { isActiveStatus, useDownloadStore, type DownloadEntry } from '../../stores/downloadStore';
import { getUserFacingDownloadMessage } from '../../utils/downloadErrors';
import { makeModelKey } from '../../utils/modelKey';
import logger from '../../utils/logger';
import { modelDownloadService } from '../modelDownloadService';
import { uniformDownloadId } from '../modelDownloadService/uniformId';
import { modelManager } from '../modelManager';
import { mmProjLocalName } from '../modelManager/download';
import { buildDownloadedModel, persistDownloadedModel } from '../modelManager/storage';
import { queuedPlaceholderId, rememberStart, restartNeverStarted } from '../queuedStarts';
import { selectArrivedChatModel, startModelDownload } from '../startModelDownload';
import type { DownloadedModel } from '../../types';
import { BUNDLED_MODEL, BUNDLED_PACKS, BUNDLED_ROW_PREFIX, WAITS_FOR_WIFI, bundledModelFile } from './model';
import { bundledModelPort, type BundledModelPort, type PackState } from './port';
import { asksForPacks, bundledModelState, type BundledModelState } from './rule';


const SIZES = { [BUNDLED_MODEL.weights.pack]: BUNDLED_MODEL.weights.sizeBytes, [BUNDLED_MODEL.mmproj.pack]: BUNDLED_MODEL.mmproj.sizeBytes };
const MODEL_KEY = makeModelKey(BUNDLED_MODEL.modelId, BUNDLED_MODEL.weights.name);
const DOWNLOAD_ID = `${BUNDLED_ROW_PREFIX}${MODEL_KEY}`;
const REGISTERED_ID = `${BUNDLED_MODEL.modelId}/${BUNDLED_MODEL.weights.name}`;
const LOCAL_MMPROJ = mmProjLocalName(BUNDLED_MODEL.weights.name, BUNDLED_MODEL.mmproj.name);

/**
 * The person decides about this model from here on: no launch fetches it by itself. 'waiting' while it is
 * offered for a tap, 'answered' once they started it, removed it, or got another model. 'offline' is not
 * theirs to decide: the first launch had no internet, so a later one still fetches it, setup finished or not.
 */
const HELD_KEY = 'local-llm-first-model-held';
type Hold = 'waiting' | 'offline' | 'answered';
const saveHold = (hold: Hold): Promise<void> => AsyncStorage.setItem(HELD_KEY, hold);

/** How often a phone with no internet is asked whether it has it again. */
const RECHECK_MS = 3000;
const isOnline = (port: BundledModelPort): Promise<boolean> => port.isOnline().catch(() => true);

let running: Promise<void> | null = null;
/** The first open's own download, until the phone's downloader has it. */
let starting: Promise<void> = Promise.resolve();
/** The model is on offer, waiting for a tap. */
let held = false;
/** It was held in this launch: whatever the launch had under way starts no download anymore. */
let handedOver = false;

/** Once per launch, after the download store has hydrated: adopt the packs, or follow them in. */
export function startBundledModel(port: BundledModelPort = bundledModelPort): Promise<void> {
  running ??= follow(port).catch(err => {
    logger.error('[BundledModel] start failed', err);
  });
  return running;
}

/** @public For tests: forget this launch's run. */
export function resetBundledModelForTests(): void {
  running = null;
  starting = Promise.resolve();
  held = false;
  handedOver = false;
}

/**
 * "Skip, I'll set it up": the download that started by itself stops, and the model waits for a tap. A model
 * already on the phone stays.
 */
export async function holdBundledModel(port: BundledModelPort = bundledModelPort): Promise<void> {
  if (!port.inApp || held || useAppStore.getState().downloadedModels.length > 0) return;
  held = true;
  handedOver = true;
  // Written first: closing the app right after Skip must not start the download again.
  await saveHold('waiting');
  await starting;
  await stopFetching(port);
  // It landed while the download was being stopped: there is nothing left to offer.
  if (useAppStore.getState().downloadedModels.some(model => model.id === REGISTERED_ID)) {
    held = false;
    await saveHold('answered');
    return;
  }
  showHeld();
}

/** Whatever fetches the model now stops: the regular download, or Play's packs. */
async function stopFetching(port: BundledModelPort): Promise<void> {
  const row = useDownloadStore.getState().downloads[MODEL_KEY];
  if (row && row.downloadId !== DOWNLOAD_ID) await modelDownloadService.cancel(uniformDownloadId('text', MODEL_KEY));
  else await letGoOfPacks(port);
}

/** The model as a row that waits for a tap; the hold ends when the row goes (started, or removed). */
function showHeld(): void {
  held = true;
  handedOver = true;
  // Kept for the next launch too: the offer, and the questions asked meanwhile, need it.
  saveHold('waiting').catch(err => logger.warn('[BundledModel] hold not saved', err));
  showRow('paused', 0, BUNDLED_MODEL.weights.sizeBytes + BUNDLED_MODEL.mmproj.sizeBytes);
  let last: DownloadEntry | undefined;
  const stop = useDownloadStore.subscribe(({ downloads }) => {
    const row = downloads[MODEL_KEY];
    if (row?.downloadId === DOWNLOAD_ID) return;
    held = false;
    const before = last;
    last = row;
    // A tap clears the offer, then its own download takes the row. One the phone refuses (no space) never
    // reaches the downloader, and the offer comes back with the next launch.
    if (row?.downloadId === queuedPlaceholderId(MODEL_KEY)) return;
    if (!row) {
      if (before?.status !== 'failed') Promise.resolve().then(answerIfGone, () => {});
      return;
    }
    answer();
  });
  const answer = () => {
    stop();
    saveHold('answered').catch(err => logger.warn('[BundledModel] hold not answered', err));
  };
  // Still no row once the tap has run its course: the person took the offer away, or the model is in.
  const answerIfGone = () => {
    if (!useDownloadStore.getState().downloads[MODEL_KEY]) answer();
  };
}

async function follow(port: BundledModelPort): Promise<void> {
  if (useAppStore.getState().downloadedModels.some(model => model.id === REGISTERED_ID)) {
    // Already in the library (an earlier launch moved it, or the regular download fetched it).
    await Promise.all(BUNDLED_PACKS.map(name => port.removePack(name)));
    return;
  }
  const hold = await AsyncStorage.getItem(HELD_KEY);
  if (hold === 'answered') return;
  if (hold && useAppStore.getState().downloadedModels.length > 0) { await saveHold('answered'); return; }
  if (hold === 'waiting') {
    // The app can close after Skip and before the download stopped: Android carries it on.
    await stopFetching(port);
    showHeld();
    return;
  }
  // Listen before asking, so a pack that lands while the ask is answered is not missed.
  const early: PackState[] = [];
  let onState: (state: PackState) => void = state => { early.push(state); };
  const stop = port.onPack(state => onState(state));
  let recheck: ReturnType<typeof setInterval> | undefined;
  try {
    const packs: Record<string, PackState> = { ...(await port.getPacks(BUNDLED_PACKS)) };
    const ask = async (): Promise<void> => {
      if (handedOver) return;
      Object.assign(packs, await port.fetch(BUNDLED_PACKS).catch(err => {
        logger.log('[BundledModel] no packs to fetch; the regular download serves', err);
        return {};
      }));
      // Skipped while Play answered: what it just started goes back.
      if (handedOver) await Promise.all(BUNDLED_PACKS.map(name => port.removePack(name)));
    };
    // One ask per launch. A build with no packs refuses it, and stays absent.
    let owed = hold === 'offline';
    /** With no internet the ask would only fail: wait for it, then ask. False when the person gave the model up. */
    const askOnline = async (): Promise<boolean> => {
      if ((owed || wantsFirstModel()) && !(await isOnline(port))) {
        owed = true;
        if (!(await waitForInternet(port))) return false;
      }
      await ask();
      return true;
    };
    if (asksForPacks(packs, BUNDLED_PACKS) && !(await askOnline())) return;
    for (const state of early.splice(0)) packs[state.name] = state;
    let askedAgain = false;
    const next = async (): Promise<boolean> => {
      const state = bundledModelState(packs, BUNDLED_PACKS, SIZES);
      if (state.kind !== 'stopped' || state.reason === 'pack_canceled' || askedAgain) return settle(port, state, owed);
      askedAgain = true;
      logger.log(`[BundledModel] ${state.reason}; asking for the packs again`);
      if (!(await askOnline())) return true;
      return settle(port, bundledModelState(packs, BUNDLED_PACKS, SIZES), owed);
    };
    if (await next()) return;
    await new Promise<void>(resolve => {
      // One update at a time: two packs landing together must not both take the files in.
      let turn: Promise<boolean> = Promise.resolve(false);
      onState = state => {
        packs[state.name] = state;
        turn = turn.then(done => done || next());
        turn.then(done => {
          if (done) resolve();
        }, err => { logger.error('[BundledModel] pack update failed', err); resolve(); });
      };
      // Anything that came in while the first answer was shown.
      early.splice(0).forEach(onState);
      // Play says nothing when the internet goes: the row would stand at its last percent.
      let online = true;
      recheck = setInterval(() => {
        isOnline(port).then(now => {
          if (now === online) return;
          online = now;
          turn = turn.then(done => done || next());
          turn.then(done => { if (done) resolve(); }, () => resolve());
        }, () => {});
      }, RECHECK_MS);
    });
  } finally {
    clearInterval(recheck);
    stop();
  }
}

/** A fresh install with no chat model: the one a launch fetches a model for by itself. */
function wantsFirstModel(): boolean {
  const app = useAppStore.getState();
  return !app.hasCompletedOnboarding && app.downloadedModels.length === 0 && !useDownloadStore.getState().downloads[MODEL_KEY];
}

/**
 * The row says it waits for the internet until the phone has it. False when it should not go on: the
 * person skipped setup or took the row away, or got another model meanwhile.
 */
async function waitForInternet(port: BundledModelPort): Promise<boolean> {
  await saveHold('offline');
  showRow('waiting_for_network', 0, BUNDLED_MODEL.weights.sizeBytes + BUNDLED_MODEL.mmproj.sizeBytes);
  while (!(await isOnline(port))) {
    await new Promise<void>(resolve => { setTimeout(resolve, RECHECK_MS); });
    if (handedOver) return false;
    if (useDownloadStore.getState().downloads[MODEL_KEY]?.downloadId !== DOWNLOAD_ID) {
      await saveHold('answered');
      return false;
    }
  }
  return !handedOver;
}

/** Shows `state` to the person; true once nothing more will happen this launch. */
async function settle(port: BundledModelPort, state: BundledModelState, owed = false): Promise<boolean> {
  if (handedOver) return true;
  switch (state.kind) {
    case 'absent':
      if (port.inApp) await startWithoutPacks(port, owed);
      return true;
    case 'arrived':
      try {
        await adopt(port, state.paths);
      } catch (err) {
        // The pack is not whole, or did not fit: the regular download of the same model serves instead.
        logger.error('[BundledModel] the packs could not be taken in', err);
        await stopped(port, 0, BUNDLED_MODEL.weights.sizeBytes + BUNDLED_MODEL.mmproj.sizeBytes, 'pack_unusable');
      }
      return true;
    case 'arriving':
      if (!(await isOnline(port))) showRow('waiting_for_network', state.bytes, state.total);
      else if (state.waitsForWifi) showRow('waiting_for_network', state.bytes, state.total, WAITS_FOR_WIFI);
      else showRow('running', state.bytes, state.total);
      return false;
    case 'stopped':
      await stopped(port, state.bytes, state.total, state.reason);
      return true;
  }
}

/** The packs will not serve: the row says so with Retry, and on Wi-Fi the regular download takes over by itself. */
async function stopped(port: BundledModelPort, bytes: number, total: number, reason: string): Promise<void> {
  showRow('failed', bytes, total, reason);
  if (reason !== 'pack_canceled' && await port.onFreeNetwork().catch(() => false) && !handedOver) await takeOver();
}

/**
 * No packs come with this install (an APK from GitHub, F-Droid, iOS before 26): a fresh install fetches
 * the same model itself at first open, so the first chat is the one a store install gets. Not for a phone
 * that already finished onboarding or holds a model: an update never starts a download on its own.
 */
async function startWithoutPacks(port: BundledModelPort, owed: boolean): Promise<void> {
  const app = useAppStore.getState();
  if (!owed && !wantsFirstModel()) return;
  if (app.downloadedModels.length > 0) return;
  const row = useDownloadStore.getState().downloads[MODEL_KEY];
  if (row && row.downloadId !== DOWNLOAD_ID) return;
  const free = await port.onFreeNetwork().catch(() => false);
  if (handedOver) return;
  if (!free) { showHeld(); return; }
  // The row that waited for the internet makes room for the download's own, which is the person's from here:
  // cancelled, no later launch starts it again.
  if (row) useDownloadStore.getState().remove(MODEL_KEY);
  if (owed) await saveHold('answered');
  starting = startModelDownload(BUNDLED_MODEL.modelId, bundledModelFile(), { autoSelectIfEmpty: true }).catch(err => {
    logger.error('[BundledModel] download without packs failed to start', err);
  });
}

/** The regular download of the same model, as a tap on the stopped row's Retry would start it. */
async function takeOver(): Promise<void> {
  const row = useDownloadStore.getState().downloads[MODEL_KEY];
  if (row?.downloadId === DOWNLOAD_ID) await restartNeverStarted(row);
}

function showRow(status: 'running' | 'waiting_for_network' | 'paused' | 'failed', bytes: number, total: number, reason?: string): void {
  const downloads = useDownloadStore.getState();
  const existing = downloads.downloads[MODEL_KEY];
  // The regular downloader already fetches this model: that row is the one to follow.
  if (existing && existing.downloadId !== DOWNLOAD_ID) return;
  if (!existing) {
    downloads.add({
      modelKey: MODEL_KEY,
      downloadId: DOWNLOAD_ID,
      modelId: BUNDLED_MODEL.modelId,
      fileName: BUNDLED_MODEL.weights.name,
      quantization: BUNDLED_MODEL.quantization,
      modelType: 'text',
      status: 'running',
      bytesDownloaded: 0,
      totalBytes: BUNDLED_MODEL.weights.sizeBytes,
      combinedTotalBytes: total,
      progress: 0,
      createdAt: Date.now(),
      mmProjFileName: LOCAL_MMPROJ,
      mmProjFileSize: BUNDLED_MODEL.mmproj.sizeBytes,
    });
    // Retry of a stopped pack is the regular download of the same model.
    rememberStart(MODEL_KEY, () => startModelDownload(BUNDLED_MODEL.modelId, bundledModelFile(), { autoSelectIfEmpty: true }));
  }
  useDownloadStore.getState().updateProgress(DOWNLOAD_ID, bytes, total);
  if (status === 'failed') {
    useDownloadStore.getState().setStatus(DOWNLOAD_ID, 'failed', {
      message: reason === 'pack_storage' ? getUserFacingDownloadMessage(undefined, 'disk_full') : 'The download stopped. Retry downloads it again.',
      code: reason,
    });
  } else {
    useDownloadStore.getState().setStatus(DOWNLOAD_ID, status, reason ? { message: '', code: reason } : undefined);
  }
}

/** The library already has this model and its files are whole: a late pack has nothing to add. */
async function alreadyWhole(): Promise<boolean> {
  const model = useAppStore.getState().downloadedModels.find(m => m.id === REGISTERED_ID);
  if (!model || !(await RNFS.exists(model.filePath))) return false;
  return Number((await RNFS.stat(model.filePath)).size) === BUNDLED_MODEL.weights.sizeBytes;
}

/** The packs' row goes and Play takes its copies back. */
async function letGoOfPacks(port: BundledModelPort): Promise<void> {
  const row = useDownloadStore.getState().downloads[MODEL_KEY];
  if (row?.downloadId === DOWNLOAD_ID) useDownloadStore.getState().remove(MODEL_KEY);
  await Promise.all(BUNDLED_PACKS.map(name => port.removePack(name)));
}

/** Puts one of a pack's files in the models folder, whole or not at all. */
async function bringInto(port: BundledModelPort, dir: string, from: string, name: string, sizeBytes: number): Promise<string> {
  const to = `${dir}/${name}`;
  // Checked before the old file goes: with nothing whole to put in its place, it stays.
  if (!(await RNFS.exists(from))) throw new Error(`The pack holds no ${name}`);
  await assertSize(from, name, sizeBytes);
  let ready = from;
  if (!port.canMoveFiles) {
    // Closing the app mid-copy leaves the .part, never half a model under the model's own name.
    ready = `${to}.part`;
    if (await RNFS.exists(ready)) await RNFS.unlink(ready);
    try {
      await RNFS.copyFile(from, ready);
      await assertSize(ready, name, sizeBytes);
    } catch (err) {
      await RNFS.unlink(ready).catch(() => {});
      throw err;
    }
  }
  if (await RNFS.exists(to)) await RNFS.unlink(to);
  await RNFS.moveFile(ready, to);
  return to;
}

async function assertSize(path: string, name: string, sizeBytes: number): Promise<void> {
  const size = Number((await RNFS.stat(path)).size);
  if (size !== sizeBytes) throw new Error(`The pack's ${name} is not whole: ${size} of ${sizeBytes} bytes`);
}

async function adopt(port: BundledModelPort, paths: Record<string, string>): Promise<void> {
  await modelManager.initialize();
  // A chat may be reading the file, so a model that is here is never replaced.
  if (await alreadyWhole()) return letGoOfPacks(port);
  // The regular downloader is fetching it: that download finishes, and the next launch gives the packs back.
  const fetching = useDownloadStore.getState().downloads[MODEL_KEY];
  if (fetching && fetching.downloadId !== DOWNLOAD_ID && isActiveStatus(fetching.status)) return undefined;
  const dir = modelManager.getModelsDirectory();
  const { weights, mmproj, modelId } = BUNDLED_MODEL;
  const weightsPath = await bringInto(port, dir, `${paths[weights.pack]}/${weights.name}`, weights.name, weights.sizeBytes);
  // Without its projector the model still chats: it is not worth fetching 1.1 GB of weights again.
  const mmProjPath = await bringInto(port, dir, `${paths[mmproj.pack]}/${mmproj.name}`, LOCAL_MMPROJ, mmproj.sizeBytes)
    .catch(err => { logger.error('[BundledModel] the projector could not be taken in', err); return undefined; });
  const model: DownloadedModel = await buildDownloadedModel({
    modelId, file: bundledModelFile(), resolvedLocalPath: weightsPath, mmProjPath,
    expectedMmProjFileName: mmProjPath ? undefined : mmproj.name,
  });
  await persistDownloadedModel(model, dir);
  useAppStore.getState().addDownloadedModel(model);
  selectArrivedChatModel(model);
  await letGoOfPacks(port);
  logger.log(`[BundledModel] ${modelId} arrived with the app`);
  if (!mmProjPath) fetchProjector(port).catch(err => logger.error('[BundledModel] projector download failed', err));
}

/** On Wi-Fi the missing projector comes by itself; on mobile data the model's own Repair button fetches it. */
async function fetchProjector(port: BundledModelPort): Promise<void> {
  if (await port.onFreeNetwork().catch(() => false)) await modelManager.repairMmProj(BUNDLED_MODEL.modelId, bundledModelFile());
}
