/**
 * A chat model whose download finished on Android while the app was gone: the downloader had let go of its record and
 * the file was whole, but the app's saved note still said 56%. The card said "Interrupted" and Retry stayed on
 * "Queued" for good (OnePlus Nord 5, Gemma 4 E2B LiteRT, 2026-12-30).
 *
 * The phone is the boundary: its downloader's rows, the disk and storage.
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const GB = 1024 ** 3;
const FILE = 'model-Q4_K_M.gguf';
const KEY = `author/model/${FILE}`;
let device: ModelManagerDevice;

beforeEach(async () => { device = await installModelManagerDevice({ platform: 'android' }); });

const downloads = () => Object.values(require('../../../src/stores/downloadStore').useDownloadStore.getState().downloads);
const starts = () => device.boundary.download!.module.startDownload.mock.calls.map(([params]) => params.url as string);
const inModelsFolder = (bytes: number) => {
  const { modelManager } = require('../../../src/services/modelManager');
  device.boundary.fs!.seedFile(`${modelManager.getModelsDirectory()}/${FILE}`, bytes);
};
/** It was downloading, then the app went away and the downloader let go of its record. */
const leftMidDownload = async () => {
  const { hydrateDownloadStore } = require('../../../src/services/downloadHydration');
  device.boundary.download!.seedActive({
    downloadId: '7', fileName: FILE, modelId: 'author/model', modelKey: KEY, modelType: 'text',
    status: 'running', bytesDownloaded: 1 * GB, totalBytes: 2 * GB,
  } as never);
  await hydrateDownloadStore();
  device.boundary.download!.simulateRelaunch();
};
/** What App.tsx runs at launch. */
const launch = async () => {
  await require('../../../src/services/downloadHydration').hydrateDownloadStore();
  require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
  require('../../../src/services/interruptedDownloads').continueInterruptedDownloads();
  await device.settle();
};
const retry = async () => {
  await require('../../../src/services/modelDownloadService').modelDownloadService.retry(`text:${KEY}`);
  await device.settle();
};

it('a file that is whole becomes a model at launch, with nothing downloaded again', async () => {
  await leftMidDownload();
  inModelsFolder(2 * GB);
  await launch();
  const { modelManager } = require('../../../src/services/modelManager');
  expect((await modelManager.getDownloadedModels()).map((model: { id: string }) => model.id)).toEqual([KEY]);
  expect(downloads()).toEqual([]);
  expect(starts()).toEqual([]);
});

it('a download that was cut short waits for Retry, and Retry starts it', async () => {
  await leftMidDownload();
  await launch();
  expect(downloads()).toEqual([expect.objectContaining({ status: 'failed' })]);
  expect(starts()).toEqual([]);
  await retry();
  expect(starts()).toEqual([expect.stringContaining(`/author/model/resolve/main/${FILE}`)]);
});

it('says it failed when the phone refuses the retry', async () => {
  await leftMidDownload();
  await launch();
  device.boundary.download!.module.retryDownload.mockRejectedValue(new Error('No network. Please check and retry.'));
  await retry().catch(() => {});
  expect(downloads()).toEqual([expect.objectContaining({ status: 'failed' })]);
});
