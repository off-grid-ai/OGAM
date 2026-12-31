/**
 * The search model: loaded once, counted in the RAM budget, freed whole. Real: embeddingService, OGAI-E's SDK, the
 * residency manager. Faked: the native engine and the disk (embeddingDevice).
 */
import { launchEmbeddingDevice, type EmbeddingDevice } from '../../../harness/embeddingDevice';

let device: EmbeddingDevice;
let service: any;
let residents: any;
let llama: any;

beforeEach(() => {
  device = launchEmbeddingDevice();
  service = require('../../../../src/services/rag/embedding').embeddingService;
  residents = require('../../../../src/services/modelResidency').modelResidencyManager;
  llama = require('llama.rn');
});

const loads = (): Record<string, unknown>[] => llama.initLlama.mock.calls.map(([params]: [Record<string, unknown>]) => params);
/** The next search model the engine opens answers this way. */
function nextModelAnswers(embedding: () => Promise<unknown>): { release: jest.Mock } {
  const open = llama.initLlama.getMockImplementation();
  const release = jest.fn(async () => {});
  llama.initLlama.mockImplementationOnce(async (params: unknown) => ({ ...(await open(params)), embedding, release }));
  return { release };
}

describe('loading', () => {
  it('reads the bundled model on the CPU, once, however many ask', async () => {
    await Promise.all([service.load(), service.load()]);
    await service.load();
    expect(loads()).toHaveLength(1);
    expect(loads()[0]).toMatchObject({ embedding: true, n_gpu_layers: 0, n_ctx: 512 });
    expect(service.isLoaded()).toBe(true);
  });

  it('counts in the RAM budget while it is in memory (F2)', async () => {
    await service.load();
    const resident = residents.getResidents().find((r: { key: string }) => r.key === 'embedding');
    expect(resident).toMatchObject({ type: 'embedding' });
    expect(resident.sizeMB).toBeGreaterThan(0);
    await service.unload();
    expect(residents.isResident('embedding')).toBe(false);
    expect(service.isLoaded()).toBe(false);
  });

  it('gives up on a load that hangs, and holds nothing (F5)', async () => {
    jest.useFakeTimers();
    try {
      llama.initLlama.mockImplementationOnce(() => new Promise(() => {}));
      const loading = service.load().catch((error: Error) => error);
      await jest.advanceTimersByTimeAsync(31_000);
      expect((await loading).message).toMatch('timed out');
      expect(service.isLoaded()).toBe(false);
      expect(residents.isResident('embedding')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('embedding', () => {
  it('gives one vector for each text, in order', async () => {
    await service.load();
    const vectors = await service.embedBatch(['hello', 'world']);
    expect(vectors.map((v: number[]) => v.length)).toEqual([384, 384]);
    expect(device.embedded).toEqual(['hello', 'world']);
    expect(service.getDimension()).toBe(384);
  });

  it('says so when no model is loaded, and unloading then does nothing', async () => {
    await expect(service.embed('test')).rejects.toThrow('not loaded');
    await expect(service.unload()).resolves.toBeUndefined();
  });

  it.each([['an error', new Error('ggml alloc failed')], ['a plain text', 'OOM string error']])('frees the model when the engine breaks with %s', async (_what, thrown) => {
    const { release } = nextModelAnswers(() => Promise.reject(thrown));
    await service.load();
    await expect(service.embed('test')).rejects.toThrow('Embedding failed (native error)');
    expect(service.isLoaded()).toBe(false);
    expect(release).toHaveBeenCalled();
  });

  it('keeps the model when only the request failed', async () => {
    nextModelAnswers(() => Promise.reject(new Error('unexpected error')));
    await service.load();
    await expect(service.embed('test')).rejects.toThrow('unexpected error');
    expect(service.isLoaded()).toBe(true);
  });

  it('is unloaded even when the engine fails to let go', async () => {
    const { release } = nextModelAnswers(async () => ({ embedding: [1] }));
    release.mockRejectedValue(new Error('bridge torn down'));
    await service.load();
    await service.unload();
    expect(service.isLoaded()).toBe(false);
  });
});

it('copies the bundled model out of the Android app', async () => {
  const { installNativeBoundary, GB } = require('../../../harness/nativeBoundary');
  const boundary = installNativeBoundary({ llama: true, fs: true, ram: { platform: 'android', totalBytes: 8 * GB, availBytes: 4 * GB } });
  const copied = jest.fn(async (_from: string, to: string) => boundary.fs.seedFile(to, 25 * 1024 * 1024));
  boundary.fs.module.copyFileAssets = copied;
  const { embeddingService } = require('../../../../src/services/rag/embedding');
  await embeddingService.load();
  expect(copied.mock.calls[0][0]).toBe('models/all-MiniLM-L6-v2-Q8_0.gguf');
  expect(embeddingService.isLoaded()).toBe(true);
});
