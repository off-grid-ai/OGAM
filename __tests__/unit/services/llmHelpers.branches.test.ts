/** llmHelpers: load settings per chip, thinking, reply defaults and reply speeds. */

import {
  buildModelParams,
  buildThinkingCompletionParams,
  buildCompletionParams,
  recordGenerationStats,
} from '../../../src/services/llmHelpers';
import { INFERENCE_BACKENDS } from '../../../src/types';

describe('buildModelParams — batch and MTP draft length', () => {
  it('sends OGAI-E only what the person chose, so its own chip table decides the rest', () => {
    const left = buildModelParams({ nThreads: 0, nBatch: 0, flashAttn: true, inferenceBackend: INFERENCE_BACKENDS.OPENCL }).load;
    expect(left).not.toHaveProperty('threads');
    expect(left).not.toHaveProperty('map_weights');
    expect(left).not.toHaveProperty('prompt_cache_mib');
    expect(left).not.toHaveProperty('batch');
    expect(left).not.toHaveProperty('micro_batch');
    expect(left).not.toHaveProperty('flash_attention');
    expect(buildModelParams({ nBatch: 256, flashAttn: false }).load).toMatchObject({ batch: 256, flash_attention: false });
  });

  it('loads the NPU as every release has: batch 128 unless chosen, and never flash attention', () => {
    const npu = (nBatch: number) => buildModelParams({ nBatch, flashAttn: true, inferenceBackend: INFERENCE_BACKENDS.HTP });
    expect(npu(0)).toMatchObject({ nBatch: 128, load: { batch: 128, flash_attention: false } });
    expect(npu(256)).toMatchObject({ nBatch: 256, load: { batch: 256, flash_attention: false } });
  });

  it('auto batch is the one OGAI-E gives the chip; a chosen batch wins', () => {
    expect(buildModelParams({ nBatch: 0, inferenceBackend: INFERENCE_BACKENDS.CPU }).nBatch).toBe(512);
    expect(buildModelParams({ nBatch: 256, inferenceBackend: INFERENCE_BACKENDS.CPU }).nBatch).toBe(256);
  });

  it('MTP passes the draft length (default 3) and a downloaded head as the draft model', () => {
    const on = buildModelParams({}, { speculative: { type: 'mtp', draftPath: '/head.gguf' } }).load;
    expect(on.speculative).toEqual({ kind: 'mtp', max: 3, model: '/head.gguf' });
    const five = buildModelParams({ speculativeDraftMax: 5 }, { speculative: { type: 'ngram-cache' } }).load;
    expect(five.speculative).toEqual({ kind: 'ngram', max: 5 });
    expect(buildModelParams({}, { speculative: null }).load).not.toHaveProperty('speculative');
  });
});

describe('buildModelParams — OpenCL backend branch', () => {
  it('counts an f16 cache on the GPU, whatever was chosen, and gives it layers', () => {
    const params = buildModelParams({ inferenceBackend: INFERENCE_BACKENDS.OPENCL, cacheType: 'q8_0', gpuLayers: 99 });
    expect(params.usesF16Cache).toBe(true);
    expect(params.nGpuLayers).toBe(99);
  });

  it('uses CPU backend → gpu disabled (nGpuLayers 0)', () => {
    const params = buildModelParams({
      inferenceBackend: INFERENCE_BACKENDS.CPU,
    });
    expect(params.nGpuLayers).toBe(0);
  });

  it('defaults cacheType to q8_0 when flash attn is effective and none provided', () => {
    const params = buildModelParams({});
    expect(params.usesF16Cache).toBe(false);
  });

  it('uses f16 cache when flash attn explicitly off', () => {
    const params = buildModelParams({ flashAttn: false });
    expect(params.load.kv_cache).toBe('f16');
  });
});

describe('buildThinkingCompletionParams', () => {
  it('uses deepseek reasoning_format when thinking on and not Gemma 4', () => {
    expect(buildThinkingCompletionParams(true, false)).toEqual({
      thinking: true,
      reasoning_format: 'deepseek',
      thinking_budget: expect.any(Number),
    });
  });

  it('uses auto format for Gemma 4 so llama.cpp parses its channel format natively (native-first)', () => {
    // Previously forced 'none' + hand-parse; now 'auto' lets llama.cpp populate
    // reasoning_content/tool_calls itself, with our hand-parser as a fallback only.
    expect(buildThinkingCompletionParams(true, true)).toEqual({
      thinking: true,
      reasoning_format: 'auto',
      thinking_budget: expect.any(Number),
    });
  });

  it.each([
    ['unlimited', 0, 512],
    ['as large as the whole reply', 1024, 512],
    ['smaller than the reply', 256, 256],
  ])('ends %s thinking before a 1,024 token reply does (OGAM #253)', (_what, budget, sent) => {
    expect(buildThinkingCompletionParams(true, false, budget, 1024).thinking_budget).toBe(sent);
  });

  it('uses none format when thinking disabled', () => {
    expect(buildThinkingCompletionParams(false)).toEqual({
      thinking: false,
      reasoning_format: 'none',
    });
  });
});

describe('buildCompletionParams — default fallbacks', () => {
  it('applies RESPONSE_RESERVE / 0.7 / 0.95 / 1.1 defaults when settings omitted', () => {
    const params = buildCompletionParams({});
    expect(params.max_tokens).toBe(512); // RESPONSE_RESERVE
    expect(params.temperature).toBe(0.7);
    expect(params.top_p).toBe(0.95);
    expect(params.repeat_penalty).toBe(1.1);
    expect(params.top_k).toBe(40);
    expect(params.context_shift).toBe(true);
  });

  it('honours temperature 0 (nullish coalescing, not ||)', () => {
    const params = buildCompletionParams({ temperature: 0, topP: 0, repeatPenalty: 0 });
    expect(params.temperature).toBe(0);
    expect(params.top_p).toBe(0);
    expect(params.repeat_penalty).toBe(0);
  });
});

describe('recordGenerationStats', () => {
  it('computes positive tok/s and decode rate for multi-token generation', () => {
    const stats = recordGenerationStats(2000, 500 /* ttft ms */, 10);
    expect(stats.lastTokenCount).toBe(10);
    expect(stats.lastGenerationTime).toBeCloseTo(2);
    expect(stats.lastTokensPerSecond).toBeCloseTo(5);
    expect(stats.lastTimeToFirstToken).toBeCloseTo(0.5);
    // decodeTime = 2 - 0.5 = 1.5, (10-1)/1.5 = 6
    expect(stats.lastDecodeTokensPerSecond).toBeCloseTo(6);
  });

  // Seen on Test Lab: a 7-token reply that arrived in one piece was shown as "wrote 6000.0 tokens a second".
  it('gives no writing speed for a short reply that arrived all at once', () => {
    const stats = recordGenerationStats(501, 500, 7);
    expect(stats.lastTokenCount).toBe(7);
    expect(stats.lastDecodeTokensPerSecond).toBe(0);
  });

  it('reports 0 rates when elapsed is 0 and tokenCount is 1 (guard branches)', () => {
    const stats = recordGenerationStats(0, 0, 1);
    expect(stats.lastTokensPerSecond).toBe(0);     // elapsed > 0 false
    expect(stats.lastDecodeTokensPerSecond).toBe(0); // decodeTime>0 && count>1 false
  });
});
