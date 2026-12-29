/**
 * A speech model that was downloading when the app closed. Android's downloader keeps the transfer going without
 * the app, so after a restart the app has to follow it to its end and install the file. Nothing did (Nord 5,
 * 29 Dec 2026): the 78 MB arrived, the row left Downloads and the model was offered for download again.
 *
 * The phone is the boundary: its background downloader (rows, temp files, the move out), the disk and storage.
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const MB = 1024 * 1024;
let device: ModelManagerDevice;

beforeEach(async () => { device = await installModelManagerDevice({ platform: 'android' }); });

const stt = () => require('../../../src/stores/whisperStore').useWhisperStore as typeof import('../../../src/stores/whisperStore').useWhisperStore;
const path = (model: string) => require('../../../src/services/whisperModelFiles').getModelPath(model) as string;
const rows = () => Object.values(require('../../../src/stores/downloadStore').useDownloadStore.getState().downloads) as Array<{ status: string; modelId: string }>;
const running = (model: string, over: object = {}) => device.boundary.download!.seedActive({
  downloadId: `native-${model}`, fileName: `ggml-${model}.bin`, modelId: `whisper-${model}`, modelType: 'stt',
  status: 'running', bytesDownloaded: 14 * MB, totalBytes: 75 * MB, ...over,
});
/** What App.tsx runs at launch: the rows first, then the speech downloads still under way. */
const launch = async () => {
  await require('../../../src/services/downloadHydration').hydrateDownloadStore();
  const done = require('../../../src/services/sttDownloadRecovery').continueSttDownloads() as Promise<void>;
  await device.settle();
  return done;
};

it('installs a speech model whose download kept running while the app was closed', async () => {
  running('tiny');
  const recovered = await Promise.race([launch().then(() => 'ended'), device.settle().then(() => 'following')]);
  expect(recovered).toBe('following');
  expect(rows()).toHaveLength(1);

  await device.finishDownload('native-tiny', 75 * MB);
  await device.settle();
  expect(await device.fs.exists(path('tiny'))).toBe(true);
  expect(stt().getState().presentModelIds).toContain('tiny');
  expect(stt().getState().downloadedModelId).toBe('tiny');
  expect(rows()).toEqual([]);
  // Followed, not started over.
  expect(device.nativeRows()).toHaveLength(1);
});

it('installs one that finished while the app was closed', async () => {
  device.seedFinishedNativeRow({ downloadId: 'done', fileName: 'ggml-tiny.bin', modelId: 'whisper-tiny', sizeBytes: 75 * MB });
  await launch();
  expect(await device.fs.exists(path('tiny'))).toBe(true);
  expect(stt().getState().presentModelIds).toContain('tiny');
  expect(rows()).toEqual([]);
});

it('keeps the speech model the person already uses', async () => {
  device.fs.seedFile(path('base.en'), 142 * MB);
  stt().setState({ downloadedModelId: 'base.en', presentModelIds: ['base.en'] });
  device.seedFinishedNativeRow({ downloadId: 'done', fileName: 'ggml-tiny.bin', modelId: 'whisper-tiny', sizeBytes: 75 * MB });
  await launch();
  expect(stt().getState().downloadedModelId).toBe('base.en');
  expect(stt().getState().presentModelIds).toEqual(expect.arrayContaining(['base.en', 'tiny']));
});

it('leaves a failed download as failed, with Retry', async () => {
  running('tiny', { status: 'failed', reason: 'Network lost' });
  await launch();
  expect(rows()).toMatchObject([{ status: 'failed', modelId: 'whisper-tiny' }]);
  expect(await device.fs.exists(path('tiny'))).toBe(false);
});

it('shows a download that fails after the restart as failed', async () => {
  running('tiny');
  const recovery = launch();
  await device.settle();
  await device.failDownload('native-tiny', 'Network lost', 'network_lost');
  await recovery;
  expect(rows()).toMatchObject([{ status: 'failed' }]);
});

it('a cancel after the restart stops the transfer', async () => {
  running('tiny');
  const recovery = launch();
  await device.settle();
  await stt().getState().cancelDownload('tiny');
  expect(device.nativeRows()).toEqual([]);
  expect(rows()).toEqual([]);
  recovery.catch(() => {});
});

it('does not touch a finished download whose file is gone, and does not fetch it again', async () => {
  device.boundary.download!.seedActive({ downloadId: 'gone', fileName: 'ggml-tiny.bin', modelId: 'whisper-tiny', modelType: 'stt', status: 'completed' });
  await launch();
  expect(rows()).toEqual([]);
  expect(device.boundary.download!.module.startDownload).not.toHaveBeenCalled();
});

it('carries on with the second file of a two-file model', async () => {
  const { QWEN_ASR_MODEL_ID } = require('../../../src/services/qwenAsrModel');
  const files = require('../../../src/services/whisperModelFiles').getQwenAsrFiles(QWEN_ASR_MODEL_ID);
  device.boundary.download!.seedActive({
    downloadId: 'proj', fileName: files.mmproj.name, modelId: `whisper-${QWEN_ASR_MODEL_ID}`, modelType: 'stt',
    status: 'running', totalBytes: files.mmproj.sizeBytes,
  });
  const recovery = launch();
  await device.settle();
  await device.finishDownload('proj', files.mmproj.sizeBytes);
  await device.settle();
  const next = device.nativeRows().find(r => r.fileName === files.primary.name);
  expect(next).toBeDefined();
  await device.finishDownload(next!.downloadId, files.primary.sizeBytes);
  await recovery;
  expect(stt().getState().presentModelIds).toContain(QWEN_ASR_MODEL_ID);
});
