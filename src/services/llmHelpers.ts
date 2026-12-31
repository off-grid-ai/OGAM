import { LLAMA_DEVICE_ROWS, OgaiError, deviceWord, engineFallbackSentence, type ChatParams, type LlamaChip, type LoadSettings } from '@ogai/react-native';
import { REASONING_BUDGET_AUTO, thinkingBudgetPayload, thinkingBudgetLeavingAnswerRoom, MOBILE_MTP_DRAFT_TOKENS } from '@offgrid/models';
import { Platform } from 'react-native';
import { APP_CONFIG } from '../constants';
import { useAppStore } from '../stores/appStore';
import { INFERENCE_BACKENDS } from '../types';
import { LLMPerformanceStats } from './llmTypes';
import type { SpeculativePlan } from './mtpDetection';
import logger from '../utils/logger';
import { OverridableMemoryError } from '../utils/modelLoadErrors';
import { errorCode } from './analytics/values';
import { writingSpeed } from '../utils/writingSpeed';
import { recentNativeLog, loadFailure } from './llmNativeLog';

const BYTES_PER_GB = 1024 ** 3;
const RESPONSE_RESERVE = 512;
/** Prompt compaction target. Output length is the user's model-aware maxTokens setting. */
export const CONTEXT_PROMPT_BUDGET_RATIO = 0.55;
const DEFAULT_GPU_LAYERS = Platform.OS === 'ios' ? 99 : 0;
/** The chip setting as OGAI-E names chips. */
function chipOf(backend: string | undefined): LlamaChip {
  if (backend === INFERENCE_BACKENDS.HTP) return 'hexagon';
  if (backend === INFERENCE_BACKENDS.OPENCL) return 'opencl';
  if (backend === INFERENCE_BACKENDS.CPU) return 'cpu';
  return Platform.OS === 'ios' ? 'metal' : 'cpu';
}
/** How this app has always loaded chat on a Snapdragon NPU. OGAI-E's own values are for the newest chips. */
const NPU_BATCH = 128;
/** nBatch 0 is "auto": what OGAI-E gives the chip, except on the NPU. */
export function batchForBackend(nBatch: number | undefined, backend: string | undefined): number {
  const chip = chipOf(backend);
  return nBatch || (chip === 'hexagon' ? NPU_BATCH : LLAMA_DEVICE_ROWS[chip].batch);
}
export interface ModelLoadParams {
  /** The same settings as OGAI-E takes them. */
  load: LoadSettings;
  nBatch: number;
  ctxLen: number;
  nGpuLayers: number;
  /** Whether the EFFECTIVE KV cache is f16 (OpenCL/HTP coerce to it regardless of the
   *  user setting). The single source for the memory guard's KV-size estimate — read
   *  this instead of re-deriving from settings.cacheType, which misses the coercion. */
  usesF16Cache: boolean;
}

/**
 * Backends whose native loader coerces the KV cache to f16 regardless of the user's
 * chosen cacheType: OpenCL and HTP (their llama.cpp paths don't support a quantized KV
 * cache). SINGLE source of truth — the loader, the settings display, the "settings
 * changed" diff, and the generation-details recorder must all agree via this, so the UI
 * never shows one cache type while the model ran another.
 */
export function backendForcesF16Cache(backend: string | undefined): boolean {
  return !LLAMA_DEVICE_ROWS[chipOf(backend)].quantizedKv;
}

/** The KV cache type that will ACTUALLY be used, after backend coercion to f16. */
export function effectiveCacheType(backend: string | undefined, requested: string | undefined): string {
  return backendForcesF16Cache(backend) ? 'f16' : (requested || 'q8_0');
}

/** The engine's names for ways to write several tokens at a time, as OGAI-E says them. */
const SPECULATIVE_KIND = { mtp: 'mtp', 'ngram-cache': 'ngram', 'draft-dflash': 'dflash', 'draft-eagle3': 'eagle3' } as const;

export function buildModelParams(
  settings: { nThreads?: number; nBatch?: number; contextLength?: number; flashAttn?: boolean; enableGpu?: boolean; gpuLayers?: number; cacheType?: string; inferenceBackend?: string; speculativeDraftMax?: number },
  /** What was found out about the model at load time. */
  load: {
    speculative?: SpeculativePlan | null;
    /** The most memory models may take, in MiB. */
    memoryLimitMb?: number;
    /** Replaces the model's own chat format (chatTemplateOverride). */
    chatTemplate?: string;
  } = {},
): ModelLoadParams {
  const nBatch = batchForBackend(settings.nBatch, settings.inferenceBackend);
  const ctxLen = settings.contextLength || APP_CONFIG.maxContextLength;
  // inferenceBackend takes precedence; fall back to legacy enableGpu flag
  const backend = settings.inferenceBackend;
  const gpuEnabled = backend ? backend !== INFERENCE_BACKENDS.CPU : settings.enableGpu !== false;
  const nGpuLayers = gpuEnabled ? (settings.gpuLayers ?? DEFAULT_GPU_LAYERS) : 0;
  const chosenCache = settings.cacheType || (settings.flashAttn === false ? 'f16' : undefined);
  const cacheType = effectiveCacheType(backend, chosenCache);
  const onNpu = chipOf(backend) === 'hexagon';
  const draftTokens = settings.speculativeDraftMax || MOBILE_MTP_DRAFT_TOKENS;
  return {
    load: {
      context: ctxLen,
      // What the person chose, and the NPU's own values. OGAI-E works out the rest for this phone, and keeps a chip off
      // what it can't take.
      ...(settings.nThreads ? { threads: settings.nThreads } : {}),
      ...(settings.nBatch || onNpu ? { batch: nBatch } : {}),
      ...(chosenCache ? { kv_cache: chosenCache as LoadSettings['kv_cache'] } : {}),
      ...(settings.flashAttn === false || onNpu ? { flash_attention: false } : {}),
      ...(load.memoryLimitMb ? { memory_limit_mib: load.memoryLimitMb } : {}),
      ...(load.chatTemplate ? { chat_template: load.chatTemplate } : {}),
      ...(load.speculative
        ? { speculative: { kind: SPECULATIVE_KIND[load.speculative.type], max: draftTokens, ...(load.speculative.draftPath ? { model: load.speculative.draftPath } : {}) } }
        : {}),
    },
    nBatch, ctxLen, nGpuLayers,
    // cacheType is already coerced to 'f16' above for OpenCL/HTP; OpenCL also omits the
    // explicit cache params and llama.cpp defaults to f16 — both are captured here.
    usesF16Cache: cacheType === 'f16',
  };
}
/** The chip a loaded model uses, as the engine names it. */
export const resolveGpuBackend = (enabled: boolean, devices: readonly string[]): string =>
  !enabled ? 'CPU' : (Platform.OS === 'ios' ? 'Metal' : (devices.join(', ') || 'OpenCL'));

/** Pictures are read on the GPU on an iPhone with room for it, never in the simulator. */
export function usesGpuForPictures(): boolean {
  const device = useAppStore.getState().deviceInfo;
  return Platform.OS === 'ios' && !device?.isEmulator && (device?.totalMemory ?? 0) > 4 * BYTES_PER_GB;
}

/** Why a chat model did not load, typed by its cause (llmNativeLog's loadFailure). */
export function modelLoadError(error: unknown, contextLength: number): Error {
  const failed = error instanceof Error ? error : new Error(String((error as { message?: string })?.message ?? 'Unknown error loading model'));
  if (!(failed instanceof OgaiError)) return failed;
  // The old model is still there, and the person may load this one anyway.
  if (failed.code === 'not_enough_memory') return new OverridableMemoryError(failed.message);
  if (!failed.tried.length) return failed;
  const tried = failed.tried.map(({ device, reason }) => `${deviceWord(device)}: ${reason}`).join(' | ');
  const log = recentNativeLog();
  return loadFailure(contextLength, log ? `Every chip refused the model — ${tried}\n\nllama.cpp: ${log}` : `Every chip refused the model — ${tried}`, failed.code);
}

/** Whether the engine itself failed (memory, a chip), not what was asked of it. */
export const engineBroke = (error: unknown): error is OgaiError => error instanceof OgaiError && error.code === 'engine_failed';

/** A failure inside the engine, in words the person can act on. OGAI-E has already made the model forget its chat. */
export function inferenceError(error: unknown): Error {
  if (!engineBroke(error)) return error instanceof Error ? error : new Error(String(error));
  const { message } = error;
  logger.error(`[LLM] The engine failed during a reply: ${message}`);
  return Object.assign(new Error('The answer stopped. Try again, or pick a smaller model.'), { code: errorCode(new Error(message)), detail: message });
}

/**
 * UI notice for a GPU-selected load that landed on CPU (requested GPU layers, got 0 — init
 * failure/timeout, or a device/RAM refusal). Null when nothing to report. Never a silent CPU
 * downgrade (device 2026-07-13 18:57: "Backend=GPU but ran on CPU at 3.4 tok/s").
 */
export function describeGpuFallback(info: { requestedGpuLayers: number; activeGpuLayers: number; gpuAttemptFailed: boolean; engineMovedToCpu?: boolean; engineReason?: string; crashedChip?: string | null; wrongChip?: string | null }): string | null {
  if (info.requestedGpuLayers <= 0 || info.activeGpuLayers > 0) return null;
  const chipName = (id: string) => (id === INFERENCE_BACKENDS.HTP ? 'NPU' : 'GPU');
  if (info.wrongChip) return `The ${chipName(info.wrongChip)} answers wrongly with this model, so it runs on the CPU. To try again, measure in Model settings.`;
  if (info.crashedChip) {
    const chip = chipName(info.crashedChip);
    return `The ${chip} crashed with this model, so it runs on the CPU. To try again, choose ${chip} in Model settings.`;
  }
  if (info.engineMovedToCpu) return engineFallbackSentence(info.engineReason) || "This model doesn't work on this phone's GPU, so it's running on CPU.";
  return info.gpuAttemptFailed
    ? 'GPU unavailable - it did not start, or this model needs more free memory. Running on CPU.'
    : 'GPU unavailable on this device - running on CPU.';
}
export function buildThinkingCompletionParams(enableThinking: boolean, isGemma4: boolean = false, reasoningBudget?: number, maxTokens?: number): Pick<ChatParams, 'thinking' | 'reasoning_format' | 'thinking_budget'> {
  if (!enableThinking) return { thinking: false, reasoning_format: 'none' };
  // Native-first (parse-once at the runtime boundary): Gemma 4 uses its own
  // <|channel>thought\n...<channel|> format, not DeepSeek's <think> tags. reasoning_format:'auto'
  // lets llama.cpp detect the model's chat_format and parse reasoning + tool calls NATIVELY —
  // populating reasoning_content/tool_calls and returning already-filtered content — instead of
  // forcing 'none' and hand-parsing the raw channel tags ourselves. Safe by construction: finalize
  // and resolveToolCalls only fall back to our hand-parser when the native fields are empty, so
  // native wins when it works and the hand-parser is a pure fallback. (Non-Gemma reasoning models
  // keep the known-good 'deepseek' path.)
  // The thinking-budget rule (and the llama.rn wire fragment) is the shared @offgrid/models
  // contract - desktop applies the same rule as reasoning_budget_tokens on llama-server. At the
  // budget the engine closes the thinking block and the answer still streams, so the budget always ends
  // before the reply does (OGAM #253: 1,024 tokens of thinking and no answer).
  const budget = thinkingBudgetLeavingAnswerRoom(reasoningBudget ?? REASONING_BUDGET_AUTO, Math.floor(maxTokens || RESPONSE_RESERVE));
  const { thinking_budget_tokens } = thinkingBudgetPayload(true, budget) as { thinking_budget_tokens?: number };
  return { thinking: true, reasoning_format: isGemma4 ? 'auto' : 'deepseek', ...(thinking_budget_tokens !== undefined ? { thinking_budget: thinking_budget_tokens } : {}) };
}
/** Read the trained context from a GGUF header, including architecture-prefixed keys. */
export function modelMaxContextFromMetadata(metadata: Record<string, unknown> | undefined): number | null {
  try {
    if (!metadata) return null;
    // GGUF stores the trained context under an ARCHITECTURE-prefixed key (gemma4.context_length,
    // qwen3.context_length, …). Reading only the llama key returned null for gemma/qwen → 32K slider cap.
    const arch = metadata['general.architecture'];
    const trainCtx =
      (arch && metadata[`${arch}.context_length`]) ||
      metadata['llama.context_length'] || metadata['general.context_length'] || metadata.context_length;
    if (!trainCtx) return null;
    const maxModelCtx = Number.parseInt(String(trainCtx), 10);
    return Number.isNaN(maxModelCtx) || maxModelCtx <= 0 ? null : maxModelCtx;
  } catch {
    return null;
  }
}
const STOP_TOKENS = ['</s>', '<|end|>', '<|eot_id|>'];
export function buildCompletionParams(settings: {
  maxTokens?: number; temperature?: number; topP?: number; repeatPenalty?: number;
}): ChatParams {
  return {
    // No second app-owned ceiling: the setting already uses the model's maximum, and the engine owns the fit.
    max_tokens: Math.max(1, Math.floor(settings.maxTokens || RESPONSE_RESERVE)),
    temperature: settings.temperature ?? 0.7,
    top_k: 40,
    top_p: settings.topP ?? 0.95,
    repeat_penalty: settings.repeatPenalty ?? 1.1,
    stop: STOP_TOKENS,
    context_shift: true,
  };
}
export function recordGenerationStats(
  ms: number,
  firstTokenMs: number,
  tokenCount: number,
): LLMPerformanceStats {
  const elapsed = ms / 1000;
  const tokensPerSec = elapsed > 0 ? tokenCount / elapsed : 0;
  const ttft = firstTokenMs / 1000;
  const decodeTime = elapsed - ttft;
  const decodeTokensPerSec = writingSpeed(tokenCount, decodeTime);
  logger.log(`[LLM] Generated ${tokenCount} tokens in ${elapsed.toFixed(1)}s (${tokensPerSec.toFixed(1)} tok/s, TTFT ${ttft.toFixed(2)}s)`);
  return {
    lastTokensPerSecond: tokensPerSec,
    lastDecodeTokensPerSecond: decodeTokensPerSec,
    lastTimeToFirstToken: ttft,
    lastGenerationTime: elapsed,
    lastTokenCount: tokenCount,
  };
}
