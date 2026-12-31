/**
 * The bundled chat model: Play's AI packs land LFM3-VL-2B with the app.
 *
 * The boundary is Play (a fake pack port that reports states and events) and the phone (harness/
 * modelManagerDevice: disk, storage, native downloader). The bundled model service, modelManager, the
 * stores and the regular download path run for real.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { installModelManagerDevice, type ModelManagerDevice } from '../../../harness/modelManagerDevice';
import type { BundledModelPort, PackState } from '../../../../src/services/bundledModel/port';
import { BUNDLED_MODEL, bundledModelFile } from '../../../../src/services/bundledModel/model';
import { asksForPacks, bundledModelState } from '../../../../src/services/bundledModel/rule';

const KEY = 'LiquidAI/LFM3-VL-2B-GGUF/LFM3-VL-2B-Q4_K_M.gguf';
const WEIGHTS = 1099627808;
const MMPROJ = 378996032;

function pack(name: string, status: PackState['status'], over: Partial<PackState> = {}): PackState {
  const total = name === 'chat_model' ? WEIGHTS : MMPROJ;
  return {
    name, status, totalBytes: total, errorCode: 0,
    bytesDownloaded: status === 'completed' ? total : 0,
    assetsPath: status === 'completed' ? `/data/assetpacks/${name}/assets` : null,
    ...over,
  };
}

interface FakePlay extends BundledModelPort {
  emit(state: PackState): void;
  removed: string[];
}

function fakePlay(initial: Record<string, PackState>): FakePlay {
  const listeners = new Set<(s: PackState) => void>();
  const removed: string[] = [];
  return {
    canMoveFiles: true,
    inApp: true,
    onFreeNetwork: async () => false,
    isOnline: async () => true,
    removed,
    getPacks: async names => Object.fromEntries(names.map(n => [n, initial[n]])),
    fetch: async names => Object.fromEntries(names.map(n => [n, initial[n]])),
    removePack: async name => { removed.push(name); return true; },
    onPack: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    emit: state => listeners.forEach(l => l(state)),
  };
}

let device: ModelManagerDevice;
let svc: typeof import('../../../../src/services/bundledModel');
const stores = () => require('../../../../src/stores') as typeof import('../../../../src/stores');
const downloads = () => require('../../../../src/stores/downloadStore').useDownloadStore.getState();
const isActive = (status: string) => ['pending', 'running', 'retrying', 'waiting_for_network', 'processing'].includes(status);
const flush = () => new Promise(resolve => setImmediate(resolve));
/** Play has put the packs' files on the phone. */
const landPacks = () => {
  device.fs.seedFile('/data/assetpacks/chat_model/assets/LFM3-VL-2B-Q4_K_M.gguf', WEIGHTS);
  device.fs.seedFile('/data/assetpacks/chat_mmproj/assets/mmproj-LFM3-VL-2B-F16.gguf', MMPROJ);
};

beforeEach(async () => {
  device = await installModelManagerDevice();
  svc = require('../../../../src/services/bundledModel');
  svc.resetBundledModelForTests();
  stores().useAppStore.setState({ activeModelId: null, lastTextModelId: null });
});

describe('bundled model descriptor', () => {
  it('is the catalog row the Android build fetches (one source for file, URL and hash)', () => {
    const catalog = JSON.parse(readFileSync(join(__dirname, '../../../../catalog/models.json'), 'utf8'));
    const entry = catalog.sections.models.find((m: { id: string }) => m.id === BUNDLED_MODEL.modelId);
    const { weights, mmproj } = BUNDLED_MODEL;
    expect(entry.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: weights.name, url: weights.url, sizeBytes: weights.sizeBytes, sha256: weights.sha256, role: 'primary' }),
      expect.objectContaining({ name: mmproj.name, url: mmproj.url, sizeBytes: mmproj.sizeBytes, sha256: mmproj.sha256, role: 'mmproj' }),
    ]));
    expect(entry.quant).toBe(BUNDLED_MODEL.quantization);
    // Play's per-pack cap is 1.5 GB: each file fits its own pack.
    expect(Math.max(weights.sizeBytes, mmproj.sizeBytes)).toBeLessThan(1.5e9);
  });

  it('as a download request carries the projector, so the fallback fetches the whole model', () => {
    expect(bundledModelFile()).toEqual(expect.objectContaining({
      name: 'LFM3-VL-2B-Q4_K_M.gguf', size: WEIGHTS,
      mmProjFile: expect.objectContaining({ name: 'mmproj-LFM3-VL-2B-F16.gguf', size: MMPROJ }),
    }));
  });
});

describe('bundledModelState', () => {
  const names = ['chat_model', 'chat_mmproj'];
  const sizes = { chat_model: WEIGHTS, chat_mmproj: MMPROJ };
  const state = (a: PackState, b: PackState) => bundledModelState({ chat_model: a, chat_mmproj: b }, names, sizes);

  it('no pack known to Play (sideloaded build) is absent: the regular download serves', () => {
    expect(state(pack('chat_model', 'not_installed'), pack('chat_mmproj', 'not_installed'))).toEqual({ kind: 'absent' });
    expect(bundledModelState({}, names, sizes)).toEqual({ kind: 'absent' });
    expect(state(pack('chat_model', 'unknown'), pack('chat_mmproj', 'downloading'))).toEqual({ kind: 'absent' });
  });

  it('on its way counts an arrived pack whole and the other by its bytes so far', () => {
    expect(state(pack('chat_model', 'downloading', { bytesDownloaded: 500 }), pack('chat_mmproj', 'completed', { assetsPath: null })))
      .toEqual({ kind: 'arriving', bytes: 500 + MMPROJ, total: WEIGHTS + MMPROJ, waitsForWifi: false });
  });

  it('held for Wi-Fi says so; a size Play has not reported yet comes from the catalog', () => {
    expect(state(pack('chat_model', 'waiting_for_wifi', { totalBytes: 0 }), pack('chat_mmproj', 'pending', { totalBytes: 0 })))
      .toEqual({ kind: 'arriving', bytes: 0, total: WEIGHTS + MMPROJ, waitsForWifi: true });
  });

  it('a failed or canceled pack stops the arrival', () => {
    expect(state(pack('chat_model', 'failed', { bytesDownloaded: 7 }), pack('chat_mmproj', 'downloading'))).toEqual(
      { kind: 'stopped', bytes: 7, total: WEIGHTS + MMPROJ, reason: 'pack_failed' });
    expect(state(pack('chat_model', 'canceled', { totalBytes: 0 }), pack('chat_mmproj', 'completed', { totalBytes: 0, assetsPath: null }))).toEqual(
      expect.objectContaining({ kind: 'stopped', reason: 'pack_canceled' }));
    const reason = (errorCode: number) => (state(pack('chat_model', 'failed', { errorCode }), pack('chat_mmproj', 'pending')) as { reason?: string }).reason;
    expect([-6, -10, -7, -13, -15, -100].map(reason)).toEqual(['pack_network', 'pack_storage', 'pack_refused', 'pack_refused', 'pack_refused', 'pack_failed']);
  });

  it('asks for the packs only when Play holds one it has not started', () => {
    expect(asksForPacks({ chat_model: pack('chat_model', 'not_installed'), chat_mmproj: pack('chat_mmproj', 'completed') }, names)).toBe(true);
    expect(asksForPacks({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'pending') }, names)).toBe(false);
    expect(asksForPacks({ chat_model: pack('chat_model', 'failed'), chat_mmproj: pack('chat_mmproj', 'completed') }, names)).toBe(false);
    expect(asksForPacks({}, names)).toBe(false);
  });

  it('arrived only when every pack has landed with its folder', () => {
    expect(state(pack('chat_model', 'completed'), pack('chat_mmproj', 'completed'))).toEqual({
      kind: 'arrived', paths: { chat_model: '/data/assetpacks/chat_model/assets', chat_mmproj: '/data/assetpacks/chat_mmproj/assets' },
    });
  });
});

describe('startBundledModel', () => {
  it('packs already on the phone move into the library and become the chat model', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') });
    landPacks();
    await svc.startBundledModel(play);

    const app = stores().useAppStore.getState();
    const model = app.downloadedModels.find(m => m.id === KEY) as Record<string, unknown> | undefined;
    expect(model).toEqual(expect.objectContaining({
      filePath: `${device.modelsDir}/LFM3-VL-2B-Q4_K_M.gguf`,
      mmProjPath: expect.stringContaining(`${device.modelsDir}/`),
      fileSize: WEIGHTS,
    }));
    // Moved, not copied: the pack folder no longer holds the weights.
    expect(await device.fs.exists('/data/assetpacks/chat_model/assets/LFM3-VL-2B-Q4_K_M.gguf')).toBe(false);
    expect(app.activeModelId).toBe(KEY);
    expect(downloads().downloads[KEY]).toBeUndefined();
    expect(play.removed.sort()).toEqual(['chat_mmproj', 'chat_model']);
  });

  it('a file left in the models folder by an earlier try is replaced by the arrived one', async () => {
    device.fs.seedFile(`${device.modelsDir}/LFM3-VL-2B-Q4_K_M.gguf`, 12);
    landPacks();
    await svc.startBundledModel(fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }));
    const model = stores().useAppStore.getState().downloadedModels.find(m => m.id === KEY);
    expect(model?.fileSize).toBe(WEIGHTS);
  });

  it('with no port given it asks the platform: outside the app (this test, the web preview) there is no native module, and nothing downloads', async () => {
    await expect(svc.startBundledModel()).resolves.toBeUndefined();
    expect(downloads().downloads[KEY]).toBeUndefined();
  });

  it('on iOS the files are copied out of the system storage, then the pack is removed', async () => {
    landPacks();
    const play = { ...fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }), canMoveFiles: false };
    await svc.startBundledModel(play);
    expect(stores().useAppStore.getState().downloadedModels.find(m => m.id === KEY)?.fileSize).toBe(WEIGHTS);
    expect(await device.fs.exists(`${device.modelsDir}/LFM3-VL-2B-Q4_K_M.gguf`)).toBe(true);
  });

  it.each([true, false])('half a pack never becomes the model: the regular download serves (moves files: %s)', async canMoveFiles => {
    landPacks();
    device.fs.seedFile('/data/assetpacks/chat_model/assets/LFM3-VL-2B-Q4_K_M.gguf', WEIGHTS / 2);
    const play = { ...fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }), canMoveFiles, onFreeNetwork: async () => true };
    await svc.startBundledModel(play);
    await device.settle();
    expect(stores().useAppStore.getState().downloadedModels).toEqual([]);
    expect(await device.fs.exists(`${device.modelsDir}/LFM3-VL-2B-Q4_K_M.gguf`)).toBe(false);
    expect(isActive(downloads().downloads[KEY]?.status)).toBe(true);
  });

  it.each([true, false])('half a projector leaves the model ready to chat, and only the projector is fetched (Wi-Fi: %s)', async wifi => {
    landPacks();
    device.fs.seedFile('/data/assetpacks/chat_mmproj/assets/mmproj-LFM3-VL-2B-F16.gguf', MMPROJ / 2);
    const play = { ...fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }), onFreeNetwork: async () => wifi };
    await svc.startBundledModel(play);
    await flush();
    await device.settle();

    const app = stores().useAppStore.getState();
    expect(app.activeModelId).toBe(KEY);
    const model = app.downloadedModels.find(m => m.id === KEY) as unknown as Record<string, unknown>;
    expect(model.mmProjPath).toBeUndefined();
    // The model's Repair button knows a projector is missing.
    expect(model.mmProjFileName).toContain('mmproj');
    expect(device.nativeRows().map(row => row.fileName)).toEqual(wifi ? [expect.stringContaining('mmproj')] : []);
  });

  it('on iOS a projector copy the disk cuts short leaves nothing behind', async () => {
    landPacks();
    const copy = device.fs.module.copyFile.getMockImplementation()!;
    device.fs.module.copyFile.mockImplementation(async (from: string, to: string) => {
      if (!from.includes('mmproj')) return copy(from, to);
      device.fs.seedFile(to, MMPROJ / 2);
      return undefined;
    });
    const play = { ...fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }), canMoveFiles: false };
    await svc.startBundledModel(play);
    await device.settle();
    expect(stores().useAppStore.getState().activeModelId).toBe(KEY);
    const left = (await device.fs.module.readDir(device.modelsDir)).map((f: { name: string }) => f.name);
    expect(left).toEqual(['LFM3-VL-2B-Q4_K_M.gguf']);
  });

  it('keeps the chat model you already chose', async () => {
    stores().useAppStore.setState({ activeModelId: 'other/model.gguf' });
    landPacks();
    await svc.startBundledModel(fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') }));
    expect(stores().useAppStore.getState().activeModelId).toBe('other/model.gguf');
    expect(stores().useAppStore.getState().downloadedModels.map(m => m.id)).toContain(KEY);
  });

  it('on its way it is one download row the chat waits on, and it lands when Play finishes', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading', { bytesDownloaded: 100 }), chat_mmproj: pack('chat_mmproj', 'pending') });
    const done = svc.startBundledModel(play);
    await flush();

    const row = downloads().downloads[KEY];
    expect(row).toEqual(expect.objectContaining({ modelType: 'text', status: 'running', bytesDownloaded: 100, combinedTotalBytes: WEIGHTS + MMPROJ }));
    // The chat opens with it as the model on its way.
    const { currentArrivingChatModel } = require('../../../../src/services/arrivingChatModel');
    expect(currentArrivingChatModel()).toEqual(expect.objectContaining({ modelId: 'LiquidAI/LFM3-VL-2B-GGUF', failed: false }));

    play.emit(pack('chat_model', 'waiting_for_wifi', { bytesDownloaded: 200 }));
    await flush();
    expect(downloads().downloads[KEY]).toEqual(expect.objectContaining({ status: 'waiting_for_network', bytesDownloaded: 200 }));

    landPacks();
    play.emit(pack('chat_model', 'completed'));
    play.emit(pack('chat_mmproj', 'completed'));
    await done;
    expect(stores().useAppStore.getState().activeModelId).toBe(KEY);
    expect(downloads().downloads[KEY]).toBeUndefined();
  });

  it('a stopped pack shows Retry, and Retry is the regular download of the same model', async () => {
    await svc.startBundledModel(fakePlay({ chat_model: pack('chat_model', 'failed', { errorCode: -6 }), chat_mmproj: pack('chat_mmproj', 'completed', { assetsPath: null }) }));
    const row = downloads().downloads[KEY];
    // The row keeps why Play stopped, so the numbers can tell a full phone from a lost connection.
    expect(row).toEqual(expect.objectContaining({ status: 'failed', errorCode: 'pack_network' }));

    const { restartNeverStarted } = require('../../../../src/services/queuedStarts');
    expect(await restartNeverStarted(row)).toBe(true);
    await device.settle();
    // The regular download starts: the projector first, then the weights, on the one row.
    expect(device.nativeRows()).toContainEqual(expect.objectContaining({ modelId: 'LiquidAI/LFM3-VL-2B-GGUF' }));
  });

  it('a pack that fails is asked for once more, and arrives without a tap', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'failed', { errorCode: -6 }), chat_mmproj: pack('chat_mmproj', 'completed') });
    play.fetch = jest.fn(async () => ({ chat_model: pack('chat_model', 'pending'), chat_mmproj: pack('chat_mmproj', 'completed') }));
    const done = svc.startBundledModel(play);
    await flush();
    expect(downloads().downloads[KEY]).toEqual(expect.objectContaining({ status: 'running' }));

    landPacks();
    play.emit(pack('chat_model', 'completed'));
    await done;
    expect(stores().useAppStore.getState().activeModelId).toBe(KEY);
    expect(play.fetch).toHaveBeenCalledTimes(1);
  });

  it('a pack that fails again on Wi-Fi is fetched by the regular download, without a tap', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'completed', { assetsPath: null }) });
    play.onFreeNetwork = async () => true;
    play.fetch = jest.fn(async () => ({ chat_model: pack('chat_model', 'failed', { errorCode: -100 }), chat_mmproj: pack('chat_mmproj', 'completed', { assetsPath: null }) }));
    const done = svc.startBundledModel(play);
    await flush();
    play.emit(pack('chat_model', 'failed', { errorCode: -100 }));
    await done;
    await device.settle();
    expect(play.fetch).toHaveBeenCalledTimes(1);
    expect(device.nativeRows()).toContainEqual(expect.objectContaining({ modelId: 'LiquidAI/LFM3-VL-2B-GGUF' }));
    expect(downloads().downloads[KEY].status).not.toBe('failed');
  });

  it('a pack the person canceled waits for their Retry, on any network', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'canceled'), chat_mmproj: pack('chat_mmproj', 'completed', { assetsPath: null }) });
    play.onFreeNetwork = async () => true;
    play.fetch = jest.fn(play.fetch);
    await svc.startBundledModel(play);
    await device.settle();
    expect(play.fetch).not.toHaveBeenCalled();
    expect(device.nativeRows()).toEqual([]);
    expect(downloads().downloads[KEY]).toEqual(expect.objectContaining({ status: 'failed', errorCode: 'pack_canceled' }));
  });

  it('a pack that lands twice at once is taken in once, and the model file stays', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'completed') });
    const done = svc.startBundledModel(play);
    await flush();
    landPacks();
    play.emit(pack('chat_model', 'completed'));
    play.emit(pack('chat_mmproj', 'completed'));
    await done;
    await device.settle();
    const model = stores().useAppStore.getState().downloadedModels.find((m: { id: string }) => m.id === KEY)!;
    expect(await device.fs.module.exists(model.filePath)).toBe(true);
    expect(play.removed).toHaveLength(2);
  });

  it('a pack that lands while the app is downloading the same model leaves that download alone', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'completed') });
    const { startModelDownload } = require('../../../../src/services/startModelDownload');
    startModelDownload(BUNDLED_MODEL.modelId, bundledModelFile(), {});
    await device.settle();
    const before = downloads().downloads[KEY].downloadId;
    const done = svc.startBundledModel(play);
    await flush();
    landPacks();
    play.emit(pack('chat_model', 'completed'));
    await done;
    expect(downloads().downloads[KEY].downloadId).toBe(before);
    expect(stores().useAppStore.getState().downloadedModels).toEqual([]);
    expect(await device.fs.module.exists('/data/assetpacks/chat_model/assets/LFM3-VL-2B-Q4_K_M.gguf')).toBe(true);
  });

  it('a pack that lands after the model is in the library never replaces its file', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'completed') });
    const done = svc.startBundledModel(play);
    await flush();
    const { modelManager } = require('../../../../src/services/modelManager');
    const filePath = `${modelManager.getModelsDirectory()}/LFM3-VL-2B-Q4_K_M.gguf`;
    device.fs.seedFile(filePath, WEIGHTS);
    stores().useAppStore.getState().addDownloadedModel({ id: KEY, name: 'LFM3-VL-2B', filePath, fileSize: WEIGHTS } as never);
    landPacks();
    play.emit(pack('chat_model', 'completed'));
    await done;
    // The pack's own copy was given back to Play, not moved over the file a chat may be reading.
    expect(await device.fs.module.exists('/data/assetpacks/chat_model/assets/LFM3-VL-2B-Q4_K_M.gguf')).toBe(true);
    expect(play.removed).toHaveLength(2);
    expect(downloads().downloads[KEY]).toBeUndefined();
  });

  it('packs Play has not started are asked for once, then arrive as the chat model', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'not_installed'), chat_mmproj: pack('chat_mmproj', 'not_installed') });
    play.fetch = jest.fn(async (names: readonly string[]) =>
      Object.fromEntries(names.map(n => [n, pack(n, 'pending')])));
    const done = svc.startBundledModel(play);
    await flush();
    expect(play.fetch).toHaveBeenCalledTimes(1);
    expect(downloads().downloads[KEY]).toEqual(expect.objectContaining({ status: 'running', combinedTotalBytes: WEIGHTS + MMPROJ }));

    landPacks();
    play.emit(pack('chat_model', 'completed'));
    play.emit(pack('chat_mmproj', 'completed'));
    await done;
    expect(stores().useAppStore.getState().activeModelId).toBe(KEY);
    expect(downloads().downloads[KEY]).toBeUndefined();
    // Once per launch: a second start asks nothing more.
    await svc.startBundledModel(play);
    expect(play.fetch).toHaveBeenCalledTimes(1);
  });

  it('a pack that lands while the ask is answered is not missed', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'not_installed'), chat_mmproj: pack('chat_mmproj', 'completed') });
    play.fetch = jest.fn(async () => {
      landPacks();
      play.emit(pack('chat_model', 'completed'));
      return { chat_model: pack('chat_model', 'pending') };
    });
    await svc.startBundledModel(play);
    expect(stores().useAppStore.getState().activeModelId).toBe(KEY);
  });

  it('a build with no packs refuses the ask, and the regular download of the same model serves', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'not_installed'), chat_mmproj: pack('chat_mmproj', 'not_installed') });
    play.fetch = jest.fn(async () => { throw new Error('APP_UNAVAILABLE'); });
    await expect(svc.startBundledModel(play)).resolves.toBeUndefined();
    expect(play.fetch).toHaveBeenCalledTimes(1);
    // Queued, not arrived: the store and the APK get the same model, the APK fetches it at first open.
    expect(downloads().downloads[KEY]?.modelId).toBe('LiquidAI/LFM3-VL-2B-GGUF');
    expect(stores().useAppStore.getState().downloadedModels.map(m => m.id)).not.toContain(KEY);
  });

  describe('the first model waits for a tap', () => {
    // As the app does at launch.
    beforeEach(() => { require('../../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders(); });
    const noPacks = (free: boolean) => {
      const play = fakePlay({ chat_model: pack('chat_model', 'not_installed'), chat_mmproj: pack('chat_mmproj', 'not_installed') });
      play.onFreeNetwork = async () => free;
      return play;
    };
    const arriving = () => require('../../../../src/services/arrivingChatModel').currentArrivingChatModel();
    const tapDownload = async () => {
      const { retryArrivingChatModel } = require('../../../../src/services/arrivingChatModel');
      await retryArrivingChatModel(arriving());
      await device.settle();
    };

    /** The same disk, nothing in memory, setup finished. */
    const nextLaunch = async () => {
      const disk = () => { const m = require('@react-native-async-storage/async-storage'); return m.default ?? m; };
      const saved = await disk().multiGet(await disk().getAllKeys());
      device = await installModelManagerDevice();
      await disk().multiSet(saved);
      require('../../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
      svc = require('../../../../src/services/bundledModel');
      stores().useAppStore.setState({ hasCompletedOnboarding: true, activeModelId: null, lastTextModelId: null });
    };

    it('on mobile data the offer is still there on the next launch', async () => {
      await svc.startBundledModel(noPacks(false));
      await svc.holdBundledModel(noPacks(false));
      await device.settle();
      await nextLaunch();
      await svc.startBundledModel(noPacks(false));
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('a Download the phone has no room for is offered again on the next launch', async () => {
      await svc.startBundledModel(noPacks(false));
      await device.settle();
      device.fs.setFreeBytes(1000);
      await tapDownload();
      expect(device.nativeRows()).toHaveLength(0);
      await nextLaunch();
      await svc.startBundledModel(noPacks(false));
      await device.settle();
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('a model that lands while Skip is stopping it is not offered again', async () => {
      const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'pending') });
      svc.startBundledModel(play);
      await device.settle();
      // Play is slow to let go, and the model is registered meanwhile.
      play.removePack = async () => { ownModel(`${BUNDLED_MODEL.modelId}/${BUNDLED_MODEL.weights.name}`); return true; };
      await svc.holdBundledModel(play);
      await device.settle();
      expect(downloads().downloads[KEY]).toBeUndefined();
    });

    it('on mobile data nothing downloads until the person taps Download', async () => {
      await svc.startBundledModel(noPacks(false));
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });

      await tapDownload();
      expect(device.nativeRows().length).toBeGreaterThan(0);
      expect(arriving().heldBytes).toBeUndefined();
    });

    describe('with no internet at first open', () => {
      beforeEach(() => { jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }); });
      afterEach(() => { jest.useRealTimers(); });
      const offline = (free = true) => {
        const net = { online: false };
        const play = { ...noPacks(free), isOnline: async () => net.online };
        play.fetch = jest.fn(play.fetch);
        return { net, play };
      };
      const pass = async (ms: number) => { await jest.advanceTimersByTimeAsync(ms); for (let i = 0; i < 20; i++) await flush(); };

      it('says it waits for the internet, then fetches the model by itself', async () => {
        const { net, play } = offline();
        svc.startBundledModel(play);
        await pass(10_000);
        expect(arriving()).toMatchObject({ waitsFor: 'internet', failed: false });
        expect(arriving().heldBytes).toBeUndefined();
        expect(play.fetch).not.toHaveBeenCalled();
        expect(device.nativeRows()).toHaveLength(0);

        net.online = true;
        await pass(5_000);
        expect(device.nativeRows().length).toBeGreaterThan(0);
        expect(arriving().waitsFor).toBeUndefined();
      });

      it('carries on at the next launch, setup finished or not', async () => {
        const first = offline();
        svc.startBundledModel(first.play);
        await pass(1_000);
        await nextLaunch();
        await Promise.all([svc.startBundledModel(noPacks(true)), pass(1_000)]);
        expect(device.nativeRows().length).toBeGreaterThan(0);
      });

      it('cancelled after it carried on, no later launch starts it again', async () => {
        const { net, play } = offline();
        svc.startBundledModel(play);
        await pass(1_000);
        net.online = true;
        await pass(5_000);
        expect(device.nativeRows().length).toBeGreaterThan(0);
        await nextLaunch();
        await Promise.all([svc.startBundledModel(noPacks(true)), pass(1_000)]);
        expect(device.nativeRows()).toHaveLength(0);
      });

      it('back on mobile data it asks before spending it', async () => {
        const { net, play } = offline(false);
        svc.startBundledModel(play);
        await pass(1_000);
        net.online = true;
        await pass(5_000);
        expect(device.nativeRows()).toHaveLength(0);
        expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
      });

      it('Skip while it waits leaves the offer, and nothing downloads later', async () => {
        const { net, play } = offline();
        svc.startBundledModel(play);
        await pass(1_000);
        await svc.holdBundledModel(play);
        net.online = true;
        await pass(10_000);
        expect(device.nativeRows()).toHaveLength(0);
        expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
      });

      it('taken away while it waits, it stays away on later launches', async () => {
        const { net, play } = offline();
        svc.startBundledModel(play);
        await pass(1_000);
        downloads().remove(KEY);
        await pass(5_000);
        net.online = true;
        await nextLaunch();
        await Promise.all([svc.startBundledModel(noPacks(true)), pass(1_000)]);
        expect(device.nativeRows()).toHaveLength(0);
        expect(arriving()).toBeNull();
      });

      it('an update on a phone that finished setup long ago waits for nothing', async () => {
        stores().useAppStore.setState({ hasCompletedOnboarding: true });
        svc.startBundledModel(offline().play);
        await pass(5_000);
        expect(downloads().downloads[KEY]).toBeUndefined();
      });

      it('a pack whose download loses the internet says so, and goes back to its percent', async () => {
        const net = { online: true };
        const play = { ...fakePlay({ chat_model: pack('chat_model', 'downloading', { bytesDownloaded: 500 }), chat_mmproj: pack('chat_mmproj', 'pending') }), isOnline: async () => net.online };
        svc.startBundledModel(play);
        await pass(1_000);
        expect(downloads().downloads[KEY].status).toBe('running');
        net.online = false;
        await pass(4_000);
        expect(arriving()).toMatchObject({ waitsFor: 'internet' });
        net.online = true;
        await pass(4_000);
        expect(downloads().downloads[KEY]).toMatchObject({ status: 'running', bytesDownloaded: 500 });
      });
    });

    it('Skip stops the download that started by itself, and the next launch starts none', async () => {
      const play = noPacks(true);
      await svc.startBundledModel(play);
      await device.settle();
      expect(isActive(downloads().downloads[KEY].status)).toBe(true);

      await svc.holdBundledModel(play);
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });

      await nextLaunch();
      await svc.startBundledModel(play);
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
      await tapDownload();
      expect(device.nativeRows().length).toBeGreaterThan(0);
    });

    it('stays on offer after the app comes back from the background', async () => {
      await svc.startBundledModel(noPacks(false));
      await require('../../../../src/services/downloadHydration').hydrateDownloadStore();
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('Skip also stops a pack the store is bringing', async () => {
      const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'pending') });
      const following = svc.startBundledModel(play);
      await flush();
      await svc.holdBundledModel(play);
      play.emit(pack('chat_model', 'canceled'));
      await following;
      expect(play.removed).toEqual(expect.arrayContaining(['chat_model', 'chat_mmproj']));
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ, failed: false });
    });

    /** A store install whose packs can be asked for; `asked` counts the asks. */
    const storeInstall = (free = true) => {
      const play = noPacks(free);
      const asked: string[][] = [];
      play.fetch = async names => {
        asked.push([...names]);
        // The person's answer in the store ends it, so a wrong ask fails the test instead of hanging it.
        return Object.fromEntries(names.map(n => [n, pack(n, 'canceled')]));
      };
      return Object.assign(play, { asked });
    };
    const ownModel = (id = 'own/other.gguf') => stores().useAppStore.getState().addDownloadedModel({
      id, name: 'Other', author: 'own', filePath: '/models/other.gguf', fileName: 'other.gguf',
      fileSize: 5, quantization: 'Q4_K_M', downloadedAt: new Date().toISOString(), engine: 'llama',
    });

    it('after Skip and another model, no later launch asks the store for this one', async () => {
      await svc.startBundledModel(noPacks(true));
      await device.settle();
      await svc.holdBundledModel(noPacks(true));
      for (let launch = 0; launch < 2; launch += 1) {
        await nextLaunch();
        ownModel();
        const play = storeInstall();
        await svc.startBundledModel(play);
        await device.settle();
        expect(play.asked).toEqual([]);
        expect(device.nativeRows()).toHaveLength(0);
      }
    });

    it('after Skip and taking the offer away, the next launch fetches nothing', async () => {
      await svc.startBundledModel(noPacks(false));
      await device.settle();
      downloads().remove(KEY);
      await device.settle();
      await nextLaunch();
      const play = storeInstall();
      await svc.startBundledModel(play);
      await device.settle();
      expect(play.asked).toEqual([]);
      expect(arriving()).toBeNull();
    });

    it('a download that outlived the app after Skip stops at the next launch', async () => {
      await svc.startBundledModel(noPacks(true));
      await device.settle();
      await svc.holdBundledModel(noPacks(true));
      await nextLaunch();
      const { startModelDownload } = require('../../../../src/services/startModelDownload');
      await startModelDownload(BUNDLED_MODEL.modelId, bundledModelFile(), { autoSelectIfEmpty: true });
      await device.settle();
      expect(device.nativeRows().length).toBeGreaterThan(0);
      await svc.startBundledModel(noPacks(true));
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('Skip while the store is still answering asks for no pack', async () => {
      const play = storeInstall();
      let answer: () => void = () => {};
      const first = play.getPacks;
      play.getPacks = async names => { await new Promise<void>(resolve => { answer = resolve; }); return first(names); };
      const following = svc.startBundledModel(play);
      await flush();
      await svc.holdBundledModel(play);
      answer();
      await following;
      expect(play.asked).toEqual([]);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('Skip while a failed pack checks for Wi-Fi starts no regular download', async () => {
      const failed = (n: string) => pack(n, 'failed', { errorCode: -6 });
      const play = fakePlay({ chat_model: failed('chat_model'), chat_mmproj: failed('chat_mmproj') });
      let answer: (free: boolean) => void = () => {};
      play.onFreeNetwork = () => new Promise<boolean>(resolve => { answer = resolve; });
      const following = svc.startBundledModel(play);
      await flush();
      await flush();
      await svc.holdBundledModel(play);
      answer(true);
      await following;
      await device.settle();
      expect(device.nativeRows()).toHaveLength(0);
      expect(arriving()).toMatchObject({ heldBytes: WEIGHTS + MMPROJ });
    });

    it('a pack the phone has no room for says so, with a smaller model to get', async () => {
      const full = (n: string) => pack(n, 'failed', { errorCode: -10 });
      await svc.startBundledModel(fakePlay({ chat_model: full('chat_model'), chat_mmproj: full('chat_mmproj') }));
      const { getUserFacingDownloadMessage } = require('../../../../src/utils/downloadErrors');
      expect(arriving()).toMatchObject({ failed: true, noSpace: getUserFacingDownloadMessage(undefined, 'disk_full') });
    });
  });

  it('with no packs, a phone that finished onboarding starts no download on its own (an update)', async () => {
    stores().useAppStore.setState({ hasCompletedOnboarding: true });
    await svc.startBundledModel(fakePlay({}));
    expect(downloads().downloads[KEY]).toBeUndefined();
    expect(stores().useAppStore.getState().downloadedModels.map(m => m.id)).not.toContain(KEY);
  });

  it('a regular download of the model already running stays the row to follow', async () => {
    const { startModelDownload } = require('../../../../src/services/startModelDownload');
    await startModelDownload(BUNDLED_MODEL.modelId, bundledModelFile(), { autoSelectIfEmpty: true });
    await device.settle();
    const before = downloads().downloads[KEY].downloadId;
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'downloading') });
    svc.startBundledModel(play);
    await flush();
    expect(downloads().downloads[KEY].downloadId).toBe(before);
  });

  it('already in the library: Play forgets the packs, and nothing else happens', async () => {
    stores().useAppStore.getState().addDownloadedModel({
      id: KEY, name: 'LFM3 VL 2B', author: 'LiquidAI', filePath: '/x', fileName: 'LFM3-VL-2B-Q4_K_M.gguf',
      fileSize: WEIGHTS, quantization: 'Q4_K_M', downloadedAt: new Date().toISOString(), engine: 'llama',
    });
    const play = fakePlay({ chat_model: pack('chat_model', 'completed'), chat_mmproj: pack('chat_mmproj', 'completed') });
    await svc.startBundledModel(play);
    expect(play.removed.sort()).toEqual(['chat_mmproj', 'chat_model']);
    expect(stores().useAppStore.getState().activeModelId).toBeNull();
  });

  it('a pack update that fails ends the follow without breaking launch', async () => {
    const play = fakePlay({ chat_model: pack('chat_model', 'downloading'), chat_mmproj: pack('chat_mmproj', 'downloading') });
    const done = svc.startBundledModel(play);
    await flush();
    // Both landed, but the files are not there: the move fails.
    play.emit(pack('chat_model', 'completed'));
    play.emit(pack('chat_mmproj', 'completed'));
    await expect(done).resolves.toBeUndefined();
    expect(stores().useAppStore.getState().downloadedModels.map(m => m.id)).not.toContain(KEY);
  });

  it('runs once per launch, and a failure is logged, never thrown into launch', async () => {
    const play = fakePlay({});
    play.getPacks = jest.fn(async () => { throw new Error('play gone'); });
    await expect(svc.startBundledModel(play)).resolves.toBeUndefined();
    await svc.startBundledModel(play);
    expect(play.getPacks).toHaveBeenCalledTimes(1);
  });
});
