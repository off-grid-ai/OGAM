/**
 * A video pack is one download to the person, however many files it has.
 *
 * SPEC (OGAM user's view): the Download Manager shows a Wan pack as one row with the pack's size and
 * progress. Each file of the pack is its own native download (key `video-file:<id>/<file>`, model id
 * `video:<id>`), and after a relaunch those native file rows never become rows of their own: a file's
 * row once replaced the pack's row and showed the file's size (100% before the pack was done).
 *
 * The real hydrateDownloadStore and download store. Device boundary only: the native download module
 * (installNativeBoundary({ download: true })), seeded with what is in flight at relaunch.
 */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';

it('a relaunch hydrates other downloads but never a video pack\'s file as its own row', async () => {
  const boundary = installNativeBoundary({ fs: true, download: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  boundary.download!.seedActive({
    downloadId: 'dl-encoder', modelId: 'video:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4',
    fileName: 'off-grid-ai%2FWan2.2-TI2V-5B-GGUF-Q4_umt5-xxl-encoder-Q4_K_M.gguf', modelType: 'video',
    bytesDownloaded: 3.3 * GB, totalBytes: 3.4 * GB,
    modelKey: 'video-file:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4/umt5-xxl-encoder-Q4_K_M.gguf', createdAt: 2,
  });
  boundary.download!.seedActive({
    downloadId: 'dl-text', modelId: 'author/chat-model', fileName: 'chat-Q4_K_M.gguf', modelType: 'text',
    bytesDownloaded: GB, totalBytes: 2 * GB,
    modelKey: 'author/chat-model/chat-Q4_K_M.gguf', combinedTotalBytes: 2 * GB, createdAt: 1,
  });
  const { hydrateDownloadStore } = require('../../../src/services/downloadHydration');
  const { useDownloadStore } = require('../../../src/stores/downloadStore');

  await hydrateDownloadStore();

  const keys = Object.keys(useDownloadStore.getState().downloads);
  expect(keys).toContain('author/chat-model/chat-Q4_K_M.gguf');
  expect(keys.filter(key => key.startsWith('video-file:'))).toEqual([]);
  // The file's native row is still there, for the video provider to reconcile by its pack id.
  expect(boundary.download!.active().map(row => row.downloadId)).toContain('dl-encoder');
});

it('returning to the app keeps a video pack\'s row while its files are still downloading', async () => {
  const boundary = installNativeBoundary({ fs: true, download: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 8 * GB } });
  boundary.download!.seedActive({
    downloadId: 'dl-dit', modelId: 'video:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4',
    fileName: 'off-grid-ai%2FWan2.2-TI2V-5B-GGUF-Q4_wan2.2-ti2v-5b-Q4_K_S.gguf', modelType: 'video',
    bytesDownloaded: GB, totalBytes: 3.1 * GB,
    modelKey: 'video-file:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4/wan2.2-ti2v-5b-Q4_K_S.gguf', createdAt: 2,
  });
  const { hydrateDownloadStore } = require('../../../src/services/downloadHydration');
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  const packKey = 'video:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4';
  useDownloadStore.getState().add({
    modelKey: packKey, downloadId: 'video-pack:off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4', modelId: packKey,
    fileName: 'Wan 2.2 TI2V 5B Turbo', quantization: 'Q4_K_S', modelType: 'video', status: 'running',
    bytesDownloaded: 2 * GB, totalBytes: 8.2 * GB, combinedTotalBytes: 8.2 * GB, progress: 0.24, createdAt: 1,
  });

  await hydrateDownloadStore();

  const pack = useDownloadStore.getState().downloads[packKey];
  expect(pack?.status).toBe('running');
  expect(pack?.bytesDownloaded).toBe(2 * GB);
});
