/**
 * A model file cut short on its way into the models folder is never taken for a finished model.
 *
 * Android copies a finished download from external to internal storage. A copy that stopped halfway
 * leaves a short file under the model's own name; the next download then "finished" from it at once
 * and the engine refused the file. Only the phone is faked here.
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const MODEL = 'author/model';
const FILE = {
  name: 'model.gguf', size: 1000, quantization: 'Q4_K_M',
  downloadUrl: 'https://huggingface.co/author/model/resolve/main/model.gguf',
} as any;

let device: ModelManagerDevice;
let startModelDownload: typeof import('../../../src/services/startModelDownload').startModelDownload;
let useDownloadStore: typeof import('../../../src/stores/downloadStore').useDownloadStore;
let useAppStore: typeof import('../../../src/stores').useAppStore;
let KEY: string;

beforeEach(async () => {
  device = await installModelManagerDevice({ platform: 'android' });
  ({ startModelDownload } = require('../../../src/services/startModelDownload'));
  ({ useDownloadStore } = require('../../../src/stores/downloadStore'));
  ({ useAppStore } = require('../../../src/stores'));
  KEY = require('../../../src/utils/modelKey').makeModelKey(MODEL, FILE.name);
});

const weights = () => `${device.modelsDir}/${FILE.name}`;
const sizeOnDisk = async () => Number((await device.fs.module.stat(weights())).size);
const registered = () => useAppStore.getState().downloadedModels.filter(m => m.fileName === FILE.name);

async function download(): Promise<void> {
  await startModelDownload(MODEL, FILE);
  await device.settle();
}

it('downloads a model again when only part of its file is on the phone', async () => {
  device.fs.seedFile(weights(), 400);

  await download();

  expect(registered()).toHaveLength(0);
  const [transfer] = device.nativeRows();
  expect(transfer?.fileName).toBe(FILE.name);

  await device.finishDownload(transfer.downloadId, FILE.size);
  expect(registered()).toHaveLength(1);
  expect(await sizeOnDisk()).toBe(FILE.size);
});

it('uses a whole file already on the phone, with no second download', async () => {
  device.fs.seedFile(weights(), FILE.size);

  await download();

  expect(device.nativeRows()).toHaveLength(0);
  expect(registered()).toHaveLength(1);
});

it('saves a download that finished before the app was closed, instead of fetching it again', async () => {
  device.fs.seedFile(weights(), 400);
  device.seedFinishedNativeRow({ downloadId: 'earlier', fileName: FILE.name, modelId: MODEL, sizeBytes: FILE.size });

  await download();

  expect(device.nativeRows().map(row => row.downloadId)).toEqual(['earlier']);
  expect(await sizeOnDisk()).toBe(FILE.size);
  expect(registered()).toHaveLength(1);
});

it('a copy that ran out of space is a failure to retry, not a finished model', async () => {
  await download();
  const [transfer] = device.nativeRows();
  // What the copy had written when the disk filled up.
  device.fs.seedFile(weights(), 400);
  device.failNextMove('No space left on device');

  await device.finishDownload(transfer.downloadId, FILE.size);

  expect(registered()).toHaveLength(0);
  expect(useDownloadStore.getState().downloads[KEY]).toMatchObject({ status: 'failed', errorCode: 'finalize_failed' });
});

it('never removes a file of the same name that another model uses', async () => {
  device.fs.seedFile(weights(), 400);
  await device.seedRegistry([{
    id: `other/model/${FILE.name}`, name: 'Other', author: 'other', filePath: weights(), fileName: FILE.name,
    fileSize: 400, quantization: 'Q4_K_M', downloadedAt: '2026-12-01T00:00:00.000Z', engine: 'llama',
  }]);

  await download();

  expect(await sizeOnDisk()).toBe(400);
  expect(device.nativeRows()).toHaveLength(0);
});
