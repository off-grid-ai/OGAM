import {
  modelMaxContextFromMetadata,
  buildModelParams,
  effectiveCacheType,
  backendForcesF16Cache,
  buildCompletionParams,
} from '../../../src/services/llmHelpers';
import { INFERENCE_BACKENDS } from '../../../src/types';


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
    expect(params.load.threads).toBe(8);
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

  it('says the GPU did not start, or was short of memory, when the GPU attempt failed', () => {
    const notice = describeGpuFallback({ requestedGpuLayers: 99, activeGpuLayers: 0, gpuAttemptFailed: true });
    expect(notice).toMatch(/running on CPU/i);
    expect(notice).toMatch(/did not start, or this model needs more free memory/i);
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

