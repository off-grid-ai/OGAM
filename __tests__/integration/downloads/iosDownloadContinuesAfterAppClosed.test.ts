/**
 * A chat model that was downloading when the iPhone app was closed. iOS drops the transfer, and the app used to wait
 * for a tap on Retry while Android carried on by itself (iPhone 17 Pro Max, 2026-12-29).
 *
 * The phone is the boundary: its downloader's rows, the disk and storage.
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const GB = 1024 ** 3;
let device: ModelManagerDevice;

beforeEach(async () => { device = await installModelManagerDevice({ platform: 'ios' }); });

const stopped = (over: object) => device.boundary.download!.seedActive({
  downloadId: '7', fileName: 'model-Q4_K_M.gguf', modelId: 'author/model', modelKey: 'author/model/model-Q4_K_M.gguf', modelType: 'text',
  status: 'failed', bytesDownloaded: 1 * GB, totalBytes: 2 * GB, ...over,
} as never);
/** What App.tsx runs at launch: the rows, the providers, then the downloads the closing cut short. */
const launch = async () => {
  await require('../../../src/services/downloadHydration').hydrateDownloadStore();
  require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
  require('../../../src/services/interruptedDownloads').continueInterruptedDownloads();
  await device.settle();
};
const starts = () => device.boundary.download!.module.startDownload.mock.calls.map(([params]) => params.url as string);

it('carries on by itself', async () => {
  stopped({ reasonCode: 'app_closed' });
  await launch();
  expect(starts()).toEqual([expect.stringContaining('/author/model/resolve/main/model-Q4_K_M.gguf')]);
});

it('a download that failed for another reason waits for Retry', async () => {
  stopped({ reasonCode: 'http_404' });
  await launch();
  expect(starts()).toEqual([]);
});

it('a model that sees pictures gets its picture file too', async () => {
  stopped({ reasonCode: 'app_closed', combinedTotalBytes: 3 * GB, metadataJson: JSON.stringify({
    mmProjFileName: 'model-Q4_K_M-mmproj.gguf', mmProjFileSize: 1 * GB,
    mmProjDownloadUrl: 'https://huggingface.co/author/model/resolve/main/mmproj-F16.gguf',
  }) });
  await launch();
  expect(starts()).toEqual(expect.arrayContaining([
    expect.stringContaining('mmproj-F16.gguf'), expect.stringContaining('model-Q4_K_M.gguf'),
  ]));
});

it('says it failed when the phone refuses to start it again', async () => {
  stopped({ reasonCode: 'app_closed' });
  device.boundary.download!.module.startDownload.mockRejectedValue(new Error('No space left on device'));
  await launch();
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  expect(Object.values(useDownloadStore.getState().downloads)).toEqual([expect.objectContaining({ status: 'failed' })]);
});
