/**
 * Onboarding downloads the version that is best on this phone, the one the model's page opens on. Only the device
 * is faked: which iPhone it is, its memory, its native MLX, and Hugging Face over the network.
 */
import { GB, installNativeBoundary } from '../../harness/nativeBoundary';

const BASE = 'Qwen/Qwen3.5-0.8B';
const MLX_REPO = 'mlx-community/Qwen3.5-0.8B-MLX-4bit';
const sibling = (rfilename: string, size: number) => ({ rfilename, size, lfs: { sha256: 'a'.repeat(64), size } });
const REPOS: Record<string, { tags: string[]; siblings: ReturnType<typeof sibling>[]; config?: unknown }> = {
  'unsloth/Qwen3.5-0.8B-GGUF': { tags: ['gguf', `base_model:${BASE}`, `base_model:quantized:${BASE}`], siblings: [] },
  [MLX_REPO]: {
    tags: ['mlx', `base_model:${BASE}`, `base_model:quantized:${BASE}`],
    siblings: [sibling('config.json', 10), sibling('model.safetensors', 0.6 * GB), sibling('tokenizer.json', 10), sibling('processor_config.json', 1)],
    config: { model_type: 'qwen3_5' },
  },
};

function installHuggingFace(online: boolean) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!online) throw new Error('Network request failed');
    const url = new URL(String(input));
    const reply = (body: unknown) => ({ ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body }) as Response;
    const repo = (id: string) => REPOS[id] && { id, downloads: 100, ...REPOS[id] };
    if (url.pathname === '/api/models') {
      const tags = url.searchParams.getAll('filter');
      return reply(Object.keys(REPOS).map(repo).filter(found => tags.every(tag => found.tags.includes(tag))));
    }
    return reply(repo(url.pathname.replace('/api/models/', '')));
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

async function starterOn(iPhone: string, online = true) {
  installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 8 * GB } });
  const info = require('react-native-device-info');
  (info.default ?? info).getDeviceId.mockReturnValue(iPhone);
  const restore = installHuggingFace(online);
  try {
    const { loadAutoSetupCompatibleCatalog } = require('../../../src/services/autoSetupCatalog');
    const { text } = await loadAutoSetupCompatibleCatalog({
      totalMemoryGB: () => 12,
      fetchTextFiles: async () => ({}),
      imageRecommendation: async () => ({ compatibleBackends: ['coreml'], recommendedBackend: 'coreml', bannerText: '' }),
      imageModels: async () => [],
    });
    return text.find((item: { name: string }) => item.name === 'Qwen 3.5 0.8B');
  } finally {
    restore();
  }
}

test('an iPhone where MLX was timed fastest gets the MLX starter, photos and all', async () => {
  const starter = await starterOn('iPhone18,2');
  expect(starter.payload.modelId).toBe(MLX_REPO);
  expect(starter.payload.file.quantization).toMatch(/^MLX/);
  expect(starter.payload.file.liteRTVision).toBe(true);
  expect(starter.id).toBe(`${MLX_REPO}/${starter.payload.file.name}`);
});

test('a phone we have not timed gets the version every phone runs', async () => {
  const starter = await starterOn('iPhone14,2');
  expect(starter.payload.modelId).toBe('unsloth/Qwen3.5-0.8B-GGUF');
});

test('with no connection the starter is still offered', async () => {
  const starter = await starterOn('iPhone18,2', false);
  expect(starter.payload.modelId).toBe('unsloth/Qwen3.5-0.8B-GGUF');
});
