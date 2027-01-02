/**
 * A chat model that finished downloading just before the app closed. The downloader had the whole file; the app had not
 * saved it as a model yet. On the next start saving it failed (the copy into the models folder needed the file's size
 * a second time), the row had already been dropped, and the model was nowhere: not on the phone, not in Downloads,
 * offered for download again (Android emulator, Qwen 3.5 2B, 2027-01-01).
 *
 * The phone is the boundary: its downloader's rows, the disk and storage.
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const FILE = 'model-Q4_K_M.gguf';
const MODEL = 'author/model';
const KEY = `${MODEL}/${FILE}`;
const SIZE = 1_280_835_840;

describe.each(['android', 'ios'] as const)('a download that finished as the app closed, on %s', platform => {
  let device: ModelManagerDevice;
  beforeEach(async () => { device = await installModelManagerDevice({ platform }); });

  const store = () => require('../../../src/stores/downloadStore').useDownloadStore.getState();
  const rows = () => Object.values(store().downloads) as Array<Record<string, unknown>>;
  const onThisPhone = () => require('../../../src/stores').useAppStore.getState().downloadedModels.map((m: { id: string }) => m.id);
  const starts = () => device.boundary.download!.module.startDownload.mock.calls;
  const finished = (extra: Record<string, unknown> = {}) => {
    device.seedFinishedNativeRow({ downloadId: 'main', fileName: FILE, modelId: MODEL, sizeBytes: SIZE });
    const row = device.nativeRows().find(r => r.downloadId === 'main')!;
    device.boundary.download!.seedActive({ ...row, modelKey: KEY, modelType: 'text', ...extra });
    return row.localUri!.replace('file://', '');
  };
  /** What App.tsx runs at every start, in its order. */
  const openApp = async () => {
    await require('../../../src/services/downloadHydration').hydrateDownloadStore();
    await require('../../../src/services/modelDownloadService/providers/textProvider').reattachTextDownloads();
    require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
    require('../../../src/services/interruptedDownloads').continueInterruptedDownloads();
    await device.settle();
  };
  const tryAgain = async () => {
    await require('../../../src/services/modelDownloadService').modelDownloadService.retry(`text:${KEY}`);
    await device.settle();
  };

  it('is on the phone at the next start, with nothing downloaded again', async () => {
    finished();
    await openApp();
    expect(onThisPhone()).toEqual([KEY]);
    expect(await device.readRegistry()).toEqual([expect.objectContaining({ id: KEY, fileSize: SIZE })]);
    expect(rows()).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('is the chat model in use when none was chosen, so a question kept for it goes', async () => {
    finished();
    await openApp();
    expect(require('../../../src/stores').useAppStore.getState().activeModelId).toBe(KEY);
  });

  it('leaves the chat model someone already uses alone', async () => {
    require('../../../src/stores').useAppStore.getState().setActiveModelId('my/model');
    finished();
    await openApp();
    expect(onThisPhone()).toContain(KEY);
    expect(require('../../../src/stores').useAppStore.getState().activeModelId).toBe('my/model');
  });

  it('comes with its photo file', async () => {
    const projector = 'model-Q4_K_M-mmproj.gguf';
    device.seedFinishedNativeRow({ downloadId: 'side', fileName: projector, modelId: MODEL, sizeBytes: 500 });
    finished({ mmProjDownloadId: 'side', combinedTotalBytes: SIZE + 500, metadataJson: JSON.stringify({ mmProjFileName: projector, mmProjFileSize: 500 }) });
    await openApp();
    expect(await device.readRegistry()).toEqual([expect.objectContaining({ id: KEY, mmProjPath: `${device.modelsDir}/${projector}` })]);
  });

  it.each([
    ['the phone is full', 'disk_full', /^Not enough storage\. Free up space/],
    ['saving fails', 'MOVE_FAILED', /could not be saved/],
  ])('stays in Downloads when %s, says so, and Try again saves it without downloading it again', async (_, code, words) => {
    finished();
    device.failNextMove('the native reason', code);
    await openApp();
    expect(onThisPhone()).toEqual([]);
    expect(rows()).toEqual([expect.objectContaining({ modelKey: KEY, status: 'failed' })]);
    const { getUserFacingDownloadMessage, isRetryable } = require('../../../src/utils/downloadErrors');
    const row = rows()[0] as { errorMessage: string; errorCode: string };
    expect(getUserFacingDownloadMessage(row.errorMessage, row.errorCode)).toMatch(words);
    expect(isRetryable(row.errorCode)).toBe(true);

    await tryAgain();
    expect(onThisPhone()).toEqual([KEY]);
    expect(rows()).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('is saved at a later start, once there is room', async () => {
    finished();
    device.failNextMove('No space left on device');
    await openApp();
    store().hydrate([]);
    require('../../../src/services/modelManager').modelManager.backgroundDownloadContext.clear();
    await openApp();
    expect(onThisPhone()).toEqual([KEY]);
  });

  it.each([
    ['cut short', (path: string) => device.fs.seedFile(path, SIZE / 2)],
    ['gone', (path: string) => device.fs.module.unlink(path)],
  ])('a file that is %s shows as failed, and Try again downloads it', async (_, damage) => {
    await damage(finished());
    await openApp();
    expect(onThisPhone()).toEqual([]);
    expect(rows()).toEqual([expect.objectContaining({ modelKey: KEY, status: 'failed' })]);
    expect(starts()).toEqual([]);

    await tryAgain();
    expect(starts()).toEqual([[expect.objectContaining({ fileName: FILE, modelId: MODEL })]]);
  });
});
