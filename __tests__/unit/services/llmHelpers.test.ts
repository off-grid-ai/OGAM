import {
  getGpuLayersForDevice,
  BYTES_PER_GB,
  supportsNativeThinking,
  getModelMaxContext,
  estimateTokens,
  fitMessagesInBudget,
  getStreamingDelta,
  buildModelParams,
  effectiveCacheType,
  backendForcesF16Cache,
  buildCompletionParams,
  captureGpuInfo,
  logContextMetadata,
  initContextWithFallback,
  completionEnd,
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

describe('supportsNativeThinking', () => {
  it('returns false when context is null', () => {
    expect(supportsNativeThinking(null)).toBe(false);
  });

  // A valid Jinja template with NO reasoning markers (Mistral 7B has a tool-use template) does
  // NOT support thinking — capability is the reasoning delimiters, not Jinja support.
  it('returns false for a jinja-supported model whose template has no reasoning markers (Mistral 7B)', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => true),
      model: { metadata: { 'tokenizer.chat_template': "{{ bos }}[INST] {{ messages }} [/INST]" } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(false);
  });

  it('returns false on exception', () => {
    const ctx = {
      get model() { throw new Error('boom'); }
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(false);
  });

  // OD7: a community reasoning model whose chat template minja cannot flag as a
  // jinja template (isJinjaSupported() === false) still emits <think> reasoning
  // that the runtime parser renders. The toggle must surface for it. The reasoning
  // signal is the delimiter in the model's own chat_template metadata, not a name.
  it('detects reasoning from a <think> chat template even when isJinjaSupported() is false (OD7 Qwythos)', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => false),
      model: { metadata: { 'tokenizer.chat_template': '{{ bos }}<think>\n{{ reasoning }}\n</think>{{ content }}' } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(true);
  });

  it('detects reasoning from a Gemma <|channel>thought template even when jinja is false', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => false),
      model: { metadata: { 'tokenizer.chat_template': 'x <|channel>thought\n y <channel|> z' } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(true);
  });

  it('detects reasoning from a Qwen <|channel|>analysis template even when jinja is false', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => false),
      model: { metadata: { 'tokenizer.chat_template': 'a <|channel|>analysis<|message|> b' } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(true);
  });

  it('stays false for a plain (non-reasoning) template when jinja is false', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => false),
      model: { metadata: { 'tokenizer.chat_template': '{{ bos }}{{ system }}{{ user }}{{ assistant }}' } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(false);
  });

  it('reads the alternate chat_template metadata key', () => {
    const ctx = {
      isJinjaSupported: jest.fn(() => false),
      model: { metadata: { chat_template: 'q <think> r </think> s' } },
    } as any;
    expect(supportsNativeThinking(ctx)).toBe(true);
  });
});

describe('getModelMaxContext', () => {
  it('returns null when metadata is missing', () => {
    const ctx = {} as any;
    expect(getModelMaxContext(ctx)).toBeNull();
  });

  it('returns null when trainCtx not found in metadata', () => {
    const ctx = { model: { metadata: {} } } as any;
    expect(getModelMaxContext(ctx)).toBeNull();
  });

  it('returns parsed context length', () => {
    const ctx = { model: { metadata: { 'llama.context_length': '4096' } } } as any;
    expect(getModelMaxContext(ctx)).toBe(4096);
  });

  it('returns null when parseInt gives NaN', () => {
    const ctx = { model: { metadata: { 'llama.context_length': 'not-a-number' } } } as any;
    expect(getModelMaxContext(ctx)).toBeNull();
  });

  it('returns null on exception', () => {
    const ctx = {
      get model() { throw new Error('boom'); }
    } as any;
    expect(getModelMaxContext(ctx)).toBeNull();
  });
});

describe('estimateTokens', () => {
  it('returns token count from context.tokenize', async () => {
    const ctx = { tokenize: jest.fn().mockResolvedValue({ tokens: [1, 2, 3] }) } as any;
    const count = await estimateTokens(ctx, 'hello');
    expect(count).toBe(3);
  });

  it('falls back to char/4 estimate on exception', async () => {
    const ctx = { tokenize: jest.fn().mockRejectedValue(new Error('fail')) } as any;
    const count = await estimateTokens(ctx, '1234'); // 4 chars → 1 token
    expect(count).toBe(1);
  });

  it('returns 0 when tokens array is empty', async () => {
    const ctx = { tokenize: jest.fn().mockResolvedValue({ tokens: [] }) } as any;
    expect(await estimateTokens(ctx, '')).toBe(0);
  });
});

function makeMsg(content: string): any {
  return { id: '1', role: 'user', content, timestamp: 0 };
}

describe('fitMessagesInBudget', () => {
  it('includes all messages when budget is large', async () => {
    const ctx = { tokenize: jest.fn().mockResolvedValue({ tokens: new Array(10).fill(1) }) } as any;
    const msgs = [makeMsg('short'), makeMsg('message')];
    const result = await fitMessagesInBudget(ctx, msgs, 1000);
    expect(result).toHaveLength(2);
  });

  it('drops older messages that exceed budget', async () => {
    // Each message tokenizes to 10 tokens + 10 overhead = 20
    const ctx = { tokenize: jest.fn().mockResolvedValue({ tokens: new Array(10).fill(1) }) } as any;
    const msgs = [makeMsg('old message'), makeMsg('new message')];
    // Budget of 25: can fit new message (20 tokens) but not both (40 tokens)
    const result = await fitMessagesInBudget(ctx, msgs, 25);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe('new message');
  });

  it('always includes at least the last message even if it exceeds budget', async () => {
    const ctx = { tokenize: jest.fn().mockResolvedValue({ tokens: new Array(100).fill(1) }) } as any;
    const msgs = [makeMsg('only message')];
    // Budget of 5: 110 tokens exceeds budget, but result should still include it
    const result = await fitMessagesInBudget(ctx, msgs, 5);
    expect(result).toHaveLength(1);
  });

  it('falls back to char estimate when tokenize throws', async () => {
    const ctx = { tokenize: jest.fn().mockRejectedValue(new Error('no tokenizer')) } as any;
    const msgs = [makeMsg('hi')]; // 2 chars → ~1 token + 10 = 11
    const result = await fitMessagesInBudget(ctx, msgs, 100);
    expect(result).toHaveLength(1);
  });
});

describe('getStreamingDelta', () => {
  it('returns undefined when nextValue is falsy', () => {
    expect(getStreamingDelta(undefined, 'prev')).toBeUndefined();
    expect(getStreamingDelta('', 'prev')).toBeUndefined();
  });

  it('returns nextValue when previousValue is empty', () => {
    expect(getStreamingDelta('hello', '')).toBe('hello');
  });

  it('returns slice when nextValue starts with previousValue', () => {
    expect(getStreamingDelta('hello world', 'hello ')).toBe('world');
  });

  it('returns undefined when slice is empty (no new content)', () => {
    expect(getStreamingDelta('same', 'same')).toBeUndefined();
  });

  it('returns nextValue when it does not start with previousValue', () => {
    expect(getStreamingDelta('different', 'prev')).toBe('different');
  });
});

describe('getModelMaxContext — alternative metadata keys', () => {
  it('reads the ARCHITECTURE-prefixed key (gemma4.context_length = 131072) — device gemma-4-E2B', () => {
    // GGUF ground truth from the device log: general.architecture=gemma4, gemma4.context_length=131072.
    // Reading only the llama-prefixed key returned null → the slider was wrongly capped at 32K.
    const ctx = { model: { metadata: { 'general.architecture': 'gemma4', 'gemma4.context_length': '131072' } } } as any;
    expect(getModelMaxContext(ctx)).toBe(131072);
  });

  it('reads the arch key for other architectures too (qwen3)', () => {
    const ctx = { model: { metadata: { 'general.architecture': 'qwen3', 'qwen3.context_length': '32768' } } } as any;
    expect(getModelMaxContext(ctx)).toBe(32768);
  });

  it('falls back to general.context_length when llama key absent', () => {
    const ctx = { model: { metadata: { 'general.context_length': '8192' } } } as any;
    expect(getModelMaxContext(ctx)).toBe(8192);
  });

  it('falls back to context_length key', () => {
    const ctx = { model: { metadata: { context_length: '4096' } } } as any;
    expect(getModelMaxContext(ctx)).toBe(4096);
  });

  it('returns null when context length is zero or negative', () => {
    const ctx = { model: { metadata: { 'llama.context_length': '0' } } } as any;
    expect(getModelMaxContext(ctx)).toBeNull();
  });
});

describe('buildModelParams', () => {
  it('uses provided nThreads and nBatch over defaults', () => {
    const params = buildModelParams('/model.gguf', { nThreads: 8, nBatch: 256 });
    expect(params.nThreads).toBe(8);
    expect(params.nBatch).toBe(256);
  });

  it('uses provided contextLength', () => {
    const params = buildModelParams('/model.gguf', { contextLength: 4096 });
    expect(params.ctxLen).toBe(4096);
  });

  it('disables GPU when enableGpu=false', () => {
    const params = buildModelParams('/model.gguf', { enableGpu: false });
    expect(params.nGpuLayers).toBe(0);
  });

  it('uses flashAttn=false settings', () => {
    const params = buildModelParams('/model.gguf', { flashAttn: false });
    expect((params.baseParams as any).flash_attn_type).toBe('off');
  });

  it('uses provided cacheType', () => {
    const params = buildModelParams('/model.gguf', { cacheType: 'f16' });
    expect((params.baseParams as any).cache_type_k).toBe('f16');
  });

  it('uses provided gpuLayers', () => {
    const params = buildModelParams('/model.gguf', { gpuLayers: 16 });
    expect(params.nGpuLayers).toBe(16);
  });

  // HTP is currently disabled via HTP_ENABLED feature flag
  it('forces f16 KV cache for HTP backend', () => {
    const params = buildModelParams('/model.gguf', {
      inferenceBackend: INFERENCE_BACKENDS.HTP,
      cacheType: 'q8_0',
    });
    expect((params.baseParams as any).cache_type_k).toBe('f16');
    expect((params.baseParams as any).cache_type_v).toBe('f16');
  });
});

describe('captureGpuInfo', () => {
  it('returns gpuEnabled=false when gpuAttemptFailed=true', () => {
    const ctx = { gpu: true, reasonNoGPU: '', devices: [] } as any;
    const info = captureGpuInfo(ctx, true, 32);
    expect(info.gpuEnabled).toBe(false);
    expect(info.activeGpuLayers).toBe(0);
  });

  it('returns gpuEnabled=true when gpu available and layers > 0', () => {
    const ctx = { gpu: true, reasonNoGPU: '', devices: ['Metal'] } as any;
    const info = captureGpuInfo(ctx, false, 32);
    expect(info.gpuEnabled).toBe(true);
    expect(info.activeGpuLayers).toBe(32);
    expect(info.gpuDevices).toEqual(['Metal']);
  });

  it('returns gpuEnabled=false when gpu unavailable', () => {
    const ctx = { gpu: false, reasonNoGPU: 'No GPU', devices: [] } as any;
    const info = captureGpuInfo(ctx, false, 32);
    expect(info.gpuEnabled).toBe(false);
    expect(info.activeGpuLayers).toBe(0);
  });

  it('carries gpuAttemptFailed through for the fallback verdict', () => {
    const ctx = { gpu: true, reasonNoGPU: '', devices: [] } as any;
    expect(captureGpuInfo(ctx, true, 32).gpuAttemptFailed).toBe(true);
    expect(captureGpuInfo(ctx, false, 32).gpuAttemptFailed).toBe(false);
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

describe('captureGpuInfo — the engine moving a model to the CPU', () => {
  it('counts a "Ran on the CPU: " reason as the engine moving it, even without gpuFallbackFrom (older JS layer)', () => {
    const info = captureGpuInfo({ gpu: false, reasonNoGPU: 'Ran on the CPU: LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU', devices: ['CPU'] } as any, true, 99);
    expect(info.engineMovedToCpu).toBe(true);
    expect(info.gpuReason).toBe('LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU');
  });

  it('does not count a plain "not available" reason as the engine moving it', () => {
    const info = captureGpuInfo({ gpu: false, reasonNoGPU: 'GPU backend is not available', devices: [] } as any, false, 99);
    expect(info.engineMovedToCpu).toBe(false);
  });
});

// The real logger writes to the console: read what it wrote there.
describe('logContextMetadata', () => {
  const logger = { log: jest.fn(), warn: jest.fn() };

  beforeEach(() => {
    logger.log = jest.spyOn(console, 'log').mockImplementation(() => undefined) as jest.Mock;
    logger.warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined) as jest.Mock;
  });
  afterEach(() => jest.restoreAllMocks());

  it('logs nothing when context has no metadata', () => {
    const ctx = {} as any;
    logContextMetadata(ctx, 4096);
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('logs warning when requested context exceeds model max', () => {
    const ctx = { model: { metadata: { 'llama.context_length': '2048' } } } as any;
    logContextMetadata(ctx, 4096);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('logs without warning when context is within model max', () => {
    const ctx = { model: { metadata: { 'llama.context_length': '8192' } } } as any;
    logContextMetadata(ctx, 4096);
    expect(logger.log).toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

// ==========================================================================
// buildCompletionParams — ctx_shift disable for Android GPU (SIGSEGV fix)
// ==========================================================================
describe('buildCompletionParams', () => {
  const defaultSettings = { maxTokens: 512, temperature: 0.7, topP: 0.95, repeatPenalty: 1.1 };

  it('enables ctx_shift by default', () => {
    const params = buildCompletionParams(defaultSettings);
    expect(params.ctx_shift).toBe(true);
  });

  it('enables ctx_shift when disableCtxShift is false', () => {
    const params = buildCompletionParams(defaultSettings, { disableCtxShift: false });
    expect(params.ctx_shift).toBe(true);
  });

  it('disables ctx_shift when disableCtxShift is true (Android GPU SIGSEGV fix)', () => {
    const params = buildCompletionParams(defaultSettings, { disableCtxShift: true });
    expect(params.ctx_shift).toBe(false);
  });

  it('preserves other params when ctx_shift is disabled', () => {
    const params = buildCompletionParams(defaultSettings, { disableCtxShift: true });
    expect(params.n_predict).toBe(512);
    expect(params.temperature).toBe(0.7);
    expect(params.top_p).toBe(0.95);
    expect(params.penalty_repeat).toBe(1.1);
    expect(params.stop).toBeDefined();
  });

  it('passes the selected max tokens without a fixed context-ratio cap', () => {
    const params = buildCompletionParams(
      { ...defaultSettings, maxTokens: 65536 },
    );
    expect(params.n_predict).toBe(65536);
  });
});

describe('initContextWithFallback — HTP device stripping and timeout', () => {
  const { initLlama } = require('llama.rn');
  const mockedInitLlama = initLlama as jest.MockedFunction<typeof initLlama>;

  const baseParams = { model: '/model.gguf', devices: ['HTP0'] };

  it('passes devices to initLlama on the first (GPU/HTP) attempt', async () => {
    const mockCtx = { gpu: true, release: jest.fn() };
    mockedInitLlama.mockResolvedValueOnce(mockCtx as any);

    await initContextWithFallback(baseParams, 2048, 99);

    expect(mockedInitLlama).toHaveBeenCalledWith(
      expect.objectContaining({ devices: ['HTP0'], n_gpu_layers: 99 }),
    );
  });

  it('says a GPU load ran on the CPU when an Android phone has no GPU driver', async () => {
    const os = Platform.OS;
    Platform.OS = 'android';
    try {
      mockedInitLlama.mockResolvedValueOnce({ gpu: false, devices: [], release: jest.fn() } as any);
      const result = await initContextWithFallback({ model: '/model.gguf' }, 2048, 24);
      expect(result).toMatchObject({ gpuAttemptFailed: true, attemptedGpuLayers: 0 });
    } finally {
      Platform.OS = os;
    }
  });

  it('strips devices from params on CPU fallback (attempt 2)', async () => {
    mockedInitLlama.mockRejectedValueOnce(new Error('HTP init failed'));
    const mockCtx = { gpu: false, release: jest.fn() };
    mockedInitLlama.mockResolvedValueOnce(mockCtx as any);

    await initContextWithFallback(baseParams, 2048, 99);

    const cpuCall = mockedInitLlama.mock.calls[1][0] as Record<string, unknown>;
    expect(cpuCall.devices).toBeUndefined();
    expect(cpuCall.n_gpu_layers).toBe(0);
  });

  it('does not retry at a smaller context when both backends fail', async () => {
    mockedInitLlama.mockRejectedValueOnce(new Error('HTP init failed'));
    mockedInitLlama.mockRejectedValueOnce(new Error('CPU init failed'));

    await expect(initContextWithFallback(baseParams, 8192, 99))
      .rejects.toThrow('selected context 8192');

    expect(mockedInitLlama).toHaveBeenCalledTimes(2);
    const cpuCall = mockedInitLlama.mock.calls[1][0] as Record<string, unknown>;
    expect(cpuCall.devices).toBeUndefined();
    expect(cpuCall.n_gpu_layers).toBe(0);
    expect(cpuCall.n_ctx).toBe(8192);
  });

  // HTP is currently disabled via HTP_ENABLED feature flag
  it('logs backend=HTP when devices contains HTP0', async () => {
    const mockCtx = { gpu: true, release: jest.fn() };
    mockedInitLlama.mockResolvedValueOnce(mockCtx as any);
    // The real logger writes to the console: read what it wrote there.
    const logger = { log: jest.spyOn(console, 'log').mockImplementation(() => undefined) };

    await initContextWithFallback(baseParams, 2048, 99);

    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('backend=HTP'),
    );
  });
});

// ==========================================================================
// GPU timeout on Android — withTimeout, tryGpuInit catch, safeRelease
// ==========================================================================

describe('initContextWithFallback — GPU timeout on Android', () => {
  const { initLlama } = require('llama.rn');
  const mockedInitLlama = initLlama as jest.MockedFunction<typeof initLlama>;
  const origPlatform = Platform.OS;

  beforeEach(() => {
    (Platform as any).OS = 'android';
    jest.useFakeTimers();
  });

  afterEach(() => {
    (Platform as any).OS = origPlatform;
    jest.useRealTimers();
  });

  it('keeps the GPU when its first load, which compiles the kernels, takes 75 seconds', async () => {
    const gpuCtx = { gpu: true, devices: ['GPUOpenCL'], release: jest.fn() };
    mockedInitLlama.mockReturnValueOnce(new Promise<any>(resolve => { setTimeout(() => resolve(gpuCtx), 75_000); }));

    const resultPromise = initContextWithFallback({ model: '/m.gguf' }, 2048, 4);
    await jest.advanceTimersByTimeAsync(75_001);
    const result = await resultPromise;

    expect(result.context).toBe(gpuCtx);
    expect(result.gpuAttemptFailed).toBe(false);
    expect(gpuCtx.release).not.toHaveBeenCalled();
  });

  it('falls back to CPU when GPU init times out (withTimeout + tryGpuInit catch)', async () => {
    let resolveGpu!: (ctx: any) => void;
    const slowGpu = new Promise<any>(resolve => { resolveGpu = resolve; });
    const cpuCtx = { gpu: false, release: jest.fn() };

    mockedInitLlama
      .mockReturnValueOnce(slowGpu)
      .mockResolvedValueOnce(cpuCtx);

    const resultPromise = initContextWithFallback({ model: '/m.gguf' }, 2048, 4);
    await jest.advanceTimersByTimeAsync(90001);
    const result = await resultPromise;

    expect(result.gpuAttemptFailed).toBe(true);
    expect(result.context).toBe(cpuCtx);

    // Resolve the late GPU promise after timeout — exercises safeRelease(nonNullCtx)
    const lateCtx = { release: jest.fn() };
    resolveGpu(lateCtx);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateCtx.release).toHaveBeenCalled();
  });

  it('safeRelease swallows error when late GPU ctx release throws', async () => {
    let resolveGpu!: (ctx: any) => void;
    const slowGpu = new Promise<any>(resolve => { resolveGpu = resolve; });
    const cpuCtx = { gpu: false, release: jest.fn() };

    mockedInitLlama
      .mockReturnValueOnce(slowGpu)
      .mockResolvedValueOnce(cpuCtx);

    const resultPromise = initContextWithFallback({ model: '/m.gguf' }, 2048, 4);
    await jest.advanceTimersByTimeAsync(90001);
    await resultPromise;

    // Late ctx whose release() throws — safeRelease must swallow the error
    const lateCtx = { release: jest.fn().mockRejectedValue(new Error('release fail')) };
    resolveGpu(lateCtx);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lateCtx.release).toHaveBeenCalled();
  });
});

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

  it('buildModelParams cache_type matches effectiveCacheType for the same inputs', () => {
    // Guards against the loader and the reporter drifting apart again.
    const params = buildModelParams('/m.gguf', { inferenceBackend: INFERENCE_BACKENDS.HTP, cacheType: 'q8_0' });
    expect((params.baseParams as any).cache_type_k).toBe(effectiveCacheType(INFERENCE_BACKENDS.HTP, 'q8_0'));
  });
});

describe('completionEnd — why a llama completion stopped (device result shapes)', () => {
  const base = { interrupted: false, stopped_eos: false, stopped_word: false, stopped_limit: 0, truncated: false, context_full: false, tokens_evaluated: 40, tokens_predicted: 20 };
  it('EOS or a stop word is a finished reply', () => {
    expect(completionEnd({ ...base, stopped_eos: true })).toBe('finished');
    expect(completionEnd({ ...base, stopped_word: '</s>' })).toBe('finished');
  });
  it('a user Stop is stopped, even when the cap flag is also set', () => {
    expect(completionEnd({ ...base, interrupted: true, stopped_limit: 1 })).toBe('stopped');
  });
  it('the n_predict cap is the token limit (B15)', () => {
    expect(completionEnd({ ...base, stopped_limit: 1 })).toBe('token-limit');
    expect(completionEnd({ ...base, stopped_limit: true })).toBe('token-limit');
    expect(completionEnd({ ...base, truncated: true })).toBe('token-limit');
  });
  it('a full window is context-full, flagged or not (ctx_shift off sets no flag)', () => {
    expect(completionEnd({ ...base, context_full: true })).toBe('context-full');
    expect(completionEnd({ ...base, tokens_evaluated: 2000, tokens_predicted: 47 }, 2048)).toBe('context-full');
  });
  it('none of those is ended early (a backend fault: the iOS background Metal error)', () => {
    expect(completionEnd(base, 2048)).toBe('ended-early');
    expect(completionEnd({ stopped_eos: false })).toBe('ended-early');
  });
  it('a result that is not native-shaped is never read as a fault', () => {
    expect(completionEnd(null)).toBe('finished');
    expect(completionEnd(undefined)).toBe('finished');
    expect(completionEnd({ interrupted: false })).toBe('finished');
  });
});
