import {
  getGpuLayersForDevice,
  BYTES_PER_GB,
  modelMaxContextFromMetadata,
  buildModelParams,
  effectiveCacheType,
  backendForcesF16Cache,
  buildCompletionParams,
} from '../../../src/services/llmHelpers';
import { Platform } from 'react-native';
import { INFERENCE_BACKENDS } from '../../../src/types';


const GB = BYTES_PER_GB;

describe('getGpuLayersForDevice', () => {
  it('disables GPU on 3GB RAM device', () => {
    expect(getGpuLayersForDevice(3 * GB, 99)).toBe(0);
  });

  it('disables GPU on 4GB RAM device (iPhone XS)', () => {
    expect(getGpuLayersForDevice(4 * GB, 99)).toBe(0);
  });

  it('keeps requested GPU layers on 6GB iOS device', () => {
    expect(getGpuLayersForDevice(6 * GB, 99)).toBe(99);
  });

  it('keeps requested GPU layers on 8GB iOS device', () => {
    expect(getGpuLayersForDevice(8 * GB, 99)).toBe(99);
  });

  it('passes through 0 GPU layers unchanged', () => {
    expect(getGpuLayersForDevice(4 * GB, 0)).toBe(0);
    expect(getGpuLayersForDevice(8 * GB, 0)).toBe(0);
  });

  describe('Android Adreno GPU caps', () => {
    const origPlatform = Platform.OS;

    beforeEach(() => {
      (Platform as any).OS = 'android';
    });

    afterEach(() => {
      (Platform as any).OS = origPlatform;
    });

    it('disables GPU on Android with 4GB RAM', () => {
      expect(getGpuLayersForDevice(4 * GB, 99)).toBe(0);
    });

    it('disables GPU on Android with 6GB RAM', () => {
      expect(getGpuLayersForDevice(6 * GB, 99)).toBe(0);
    });

    it('caps GPU layers to 12 on Android with 8GB RAM', () => {
      expect(getGpuLayersForDevice(8 * GB, 99)).toBe(12);
    });

    it('caps GPU layers to 12 on Android with 7GB RAM', () => {
      expect(getGpuLayersForDevice(7 * GB, 99)).toBe(12);
    });

    it('caps GPU layers to 24 on Android with 12GB RAM', () => {
      expect(getGpuLayersForDevice(12 * GB, 99)).toBe(24);
    });

    it('returns requested layers when under cap on Android 12GB', () => {
      expect(getGpuLayersForDevice(12 * GB, 16)).toBe(16);
    });

    it('puts a model that fits in free memory on the GPU whole (Galaxy S24: 6.9GB, 3.3GB free)', () => {
      expect(getGpuLayersForDevice(6.9 * GB, 99, { modelBytes: 0.6 * GB, availableBytes: 3.3 * GB })).toBe(99);
      expect(getGpuLayersForDevice(12 * GB, 99, { modelBytes: 3 * GB, availableBytes: 6 * GB })).toBe(99);
    });

    it('keeps the cap for a model that does not fit in free memory', () => {
      expect(getGpuLayersForDevice(6.9 * GB, 99, { modelBytes: 2 * GB, availableBytes: 3.3 * GB })).toBe(12);
      expect(getGpuLayersForDevice(12 * GB, 99, { modelBytes: 3 * GB, availableBytes: 3.3 * GB })).toBe(24);
    });

    it('keeps a 6GB phone on the CPU even when the model fits', () => {
      expect(getGpuLayersForDevice(6 * GB, 99, { modelBytes: 0.6 * GB, availableBytes: 4 * GB })).toBe(0);
    });

    it('passes through 0 GPU layers unchanged on Android', () => {
      expect(getGpuLayersForDevice(8 * GB, 0)).toBe(0);
    });
  });

  describe('iOS Metal offload cap (model size + free RAM)', () => {
    // Platform.OS is mocked as 'ios' in the test env.
    it('offloads all layers when the model fits free RAM minus the reserve', () => {
      // 4GB free − 1.6GB reserve = 2.4GB budget; a 1GB model fits → full 99.
      expect(getGpuLayersForDevice(6 * GB, 99, { modelBytes: 1 * GB, availableBytes: 4 * GB })).toBe(99);
    });

    it('scales layers down when the model exceeds the weight budget', () => {
      // budget 2.4GB, model 3GB → floor(99 * 2.4/3) = 79.
      expect(getGpuLayersForDevice(6 * GB, 99, { modelBytes: 3 * GB, availableBytes: 4 * GB })).toBe(79);
    });

    it('falls back to CPU (0) when there is no headroom over the reserve', () => {
      expect(getGpuLayersForDevice(6 * GB, 99, { modelBytes: 2 * GB, availableBytes: 1.5 * GB })).toBe(0);
    });

    it('leaves layers unchanged on iOS when model/RAM info is absent (back-compat)', () => {
      expect(getGpuLayersForDevice(6 * GB, 99)).toBe(99);
    });
  });
});

describe('modelMaxContextFromMetadata', () => {
  it('is null when the header does not say', () => {
    expect(modelMaxContextFromMetadata(undefined)).toBeNull();
    expect(modelMaxContextFromMetadata({})).toBeNull();
    expect(modelMaxContextFromMetadata({ 'llama.context_length': 'not-a-number' })).toBeNull();
  });
});

describe('modelMaxContextFromMetadata — the keys a header may use', () => {
  it('reads the ARCHITECTURE-prefixed key (gemma4.context_length = 131072) — device gemma-4-E2B', () => {
    // GGUF ground truth from the device log: general.architecture=gemma4, gemma4.context_length=131072.
    // Reading only the llama-prefixed key returned null → the slider was wrongly capped at 32K.
    const header = { 'general.architecture': 'gemma4', 'gemma4.context_length': '131072' };
    expect(modelMaxContextFromMetadata(header)).toBe(131072);
  });

  it('reads the arch key for other architectures too (qwen3)', () => {
    const header = { 'general.architecture': 'qwen3', 'qwen3.context_length': '32768' };
    expect(modelMaxContextFromMetadata(header)).toBe(32768);
  });

  it('falls back to general.context_length when llama key absent', () => {
    const header = { 'general.context_length': '8192' };
    expect(modelMaxContextFromMetadata(header)).toBe(8192);
  });

  it('falls back to context_length key', () => {
    const header = { context_length: '4096' };
    expect(modelMaxContextFromMetadata(header)).toBe(4096);
  });

  it('returns null when context length is zero or negative', () => {
    const header = { 'llama.context_length': '0' };
    expect(modelMaxContextFromMetadata(header)).toBeNull();
  });
});

describe('buildModelParams', () => {
  it('uses provided nThreads and nBatch over defaults', () => {
    const params = buildModelParams({ nThreads: 8, nBatch: 256 });
    expect(params.nThreads).toBe(8);
    expect(params.nBatch).toBe(256);
  });

  it('uses provided contextLength', () => {
    const params = buildModelParams({ contextLength: 4096 });
    expect(params.ctxLen).toBe(4096);
  });

  it('disables GPU when enableGpu=false', () => {
    const params = buildModelParams({ enableGpu: false });
    expect(params.nGpuLayers).toBe(0);
  });

  it('uses flashAttn=false settings', () => {
    const params = buildModelParams({ flashAttn: false });
    expect(params.load.flash_attention).toBe(false);
  });

  it('uses provided cacheType', () => {
    const params = buildModelParams({ cacheType: 'f16' });
    expect(params.load.kv_cache).toBe('f16');
  });

  it('uses provided gpuLayers', () => {
    const params = buildModelParams({ gpuLayers: 16 });
    expect(params.nGpuLayers).toBe(16);
  });

  it('counts an f16 KV cache on the NPU, whatever was chosen', () => {
    const params = buildModelParams({
      inferenceBackend: INFERENCE_BACKENDS.HTP,
      cacheType: 'q8_0',
    });
    expect(params.usesF16Cache).toBe(true);
  });
});

describe('describeGpuFallback — the silent GPU→CPU downgrade verdict (device 2026-07-13 18:57)', () => {
  const { describeGpuFallback } = require('../../../src/services/llmHelpers');

  it('null when the user selected CPU (nothing was downgraded)', () => {
    expect(describeGpuFallback({ requestedGpuLayers: 0, activeGpuLayers: 0, gpuAttemptFailed: false })).toBeNull();
  });

  it('null when the GPU offload succeeded', () => {
    expect(describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 24, gpuAttemptFailed: false })).toBeNull();
  });

  it('names the init failure when the GPU attempt failed (the 8000ms timeout class)', () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: true });
    expect(notice).toMatch(/running on CPU/i);
    expect(notice).toMatch(/failed or timed out/i);
  });

  it('names the device refusal when GPU was requested but never attempted (capability/RAM cap zeroed it)', () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: false });
    expect(notice).toMatch(/running on CPU/i);
    expect(notice).toMatch(/on this device/i);
  });

  it("shows the engine's own reason when the engine moved the model to the CPU (Nord 5 rc11 clip 2026-12-27)", () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: true, engineMovedToCpu: true, engineReason: 'LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU' });
    expect(notice).toBe('LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU.');
  });

  it('drops a lowercase engine tag and keeps the sentence', () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: false, engineMovedToCpu: true, engineReason: 'Ran on the CPU: some gpu decode bug: this model answers wrongly on the GPU, so it runs on the CPU' });
    expect(notice).toBe('This model answers wrongly on the GPU, so it runs on the CPU.');
  });

  it('keeps the plain line when the engine moved the model but gave no reason', () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: false, engineMovedToCpu: true, engineReason: '' });
    expect(notice).toMatch(/doesn't work on this phone's GPU/);
  });
});

// ==========================================================================
// buildCompletionParams
// ==========================================================================
describe('buildCompletionParams', () => {
  const settings = { maxTokens: 512, temperature: 0.7, topP: 0.95, repeatPenalty: 1.1 };

  it('asks for a full chat to move up; OGAI-E keeps it off a chip that crashes on it', () => {
    expect(buildCompletionParams(settings)).toMatchObject({
      context_shift: true, max_tokens: 512, temperature: 0.7, top_p: 0.95, repeat_penalty: 1.1, stop: expect.any(Array),
    });
  });

  it('passes the selected max tokens without a fixed context-ratio cap', () => {
    expect(buildCompletionParams({ ...settings, maxTokens: 65536 }).max_tokens).toBe(65536);
  });
});

// ==========================================================================

// The single source of truth for the KV-cache coercion — the loader, the settings UI,
// the reload diff, and the generation-details recorder all read these, so they agree.
describe('backendForcesF16Cache / effectiveCacheType (single source)', () => {
  it('OpenCL and HTP force f16; CPU and Metal do not', () => {
    expect(backendForcesF16Cache(INFERENCE_BACKENDS.OPENCL)).toBe(true);
    expect(backendForcesF16Cache(INFERENCE_BACKENDS.HTP)).toBe(true);
    expect(backendForcesF16Cache(INFERENCE_BACKENDS.CPU)).toBe(false);
    expect(backendForcesF16Cache(INFERENCE_BACKENDS.METAL)).toBe(false);
    expect(backendForcesF16Cache(undefined)).toBe(false);
  });

  it('coerces the requested cache to f16 on HTP/OpenCL, else passes it through', () => {
    // The exact mismatch from the bug: settings say q8_0 but HTP runs f16.
    expect(effectiveCacheType(INFERENCE_BACKENDS.HTP, 'q8_0')).toBe('f16');
    expect(effectiveCacheType(INFERENCE_BACKENDS.OPENCL, 'q4_0')).toBe('f16');
    expect(effectiveCacheType(INFERENCE_BACKENDS.CPU, 'q8_0')).toBe('q8_0');
    expect(effectiveCacheType(INFERENCE_BACKENDS.CPU, 'q4_0')).toBe('q4_0');
    expect(effectiveCacheType(INFERENCE_BACKENDS.CPU, undefined)).toBe('q8_0');
  });
});

