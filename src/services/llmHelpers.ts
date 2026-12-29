import { initLlama, LlamaContext } from 'llama.rn';
import { engineFallbackSentence, ENGINE_CPU_REASON_PREFIX } from './ogaiEngine';
import { REASONING_BUDGET_AUTO, thinkingBudgetPayload, thinkingBudgetLeavingAnswerRoom, MOBILE_BACKEND_ROWS, MOBILE_MTP_DRAFT_TOKENS, mobileCopiesWeights, mobileUbatch, mobileUseMmap, type MobileBackend } from '@offgrid/models';
import RNFS from 'react-native-fs';
import { Platform } from 'react-native';
import { APP_CONFIG } from '../constants';
import { Message, INFERENCE_BACKENDS } from '../types';
import { MultimodalSupport, LLMPerformanceStats } from './llmTypes';
import type { SpeculativePlan } from './mtpDetection';
import logger from '../utils/logger';
import { writingSpeed } from '../utils/writingSpeed';
import { templateEmitsReasoning } from '../utils/messageContent';
import { ensureNativeLogCapture, resetNativeLogCapture, recentNativeLog, loadFailure } from './llmNativeLog';

import { HTP_ENABLED } from '../config/featureFlags';
import { loadDevices } from './llmDeviceLimits';
import { hardwareService } from './hardware';

const RESPONSE_RESERVE = 512;
/** Prompt compaction target. Output length is the user's model-aware maxTokens setting. */
/**
 * The device list an NPU (Hexagon HTP) load asks llama.rn for. 'CPU' is the fallback named
 * explicitly, and it is load-bearing: llama.rn (cpp/jsi/RNLlamaJSI.cpp buildDeviceOverrides +
 * configureBackendDevices) treats a list that matches NO registered device as "not provided" and
 * falls back to its Android default, which is every GPU except HTP — the Adreno OpenCL device. So
 * `['HTP0']` alone on a phone whose Hexagon session did not open (ggml-hexagon drops HTP0 from the
 * registry when the session probe fails) silently put every layer on OpenCL, and the Adreno driver
 * killed the app mid-reply. With 'CPU' in the list the same miss resolves to a CPU-only context:
 * llama.rn never offloads to the CPU device itself, so on a phone where HTP0 exists this list
 * selects exactly what `['HTP0']` did.
 */
export const HTP_DEVICES: readonly string[] = ['HTP0', 'CPU'];

/** Whether an initialised context actually landed on the NPU (llama.rn reports the devices the model uses). */
function contextUsesHtp(context: LlamaContext): boolean {
  const devices = (context as unknown as { devices?: unknown }).devices;
  return Array.isArray(devices) && devices.some(d => typeof d === 'string' && d.startsWith('HTP'));
}

/** Whether a load that asked for the NPU, or for the GPU on Android, came back without it. */
function chipMissing(context: LlamaContext, isHtp: boolean): boolean {
  return isHtp ? !contextUsesHtp(context) : Platform.OS === 'android' && context.gpu === false;
}

export const CONTEXT_PROMPT_BUDGET_RATIO = 0.55;
const DEFAULT_THREADS = 4; // targets performance cores only; over-threading onto efficiency cores (A520) hurts
const DEFAULT_GPU_LAYERS = Platform.OS === 'ios' ? 99 : 0;
function getOptimalThreadCount(): number { return DEFAULT_THREADS; }
/** nBatch 0 is "auto": the shared backend row's batch (128 on HTP, 512 on CPU, OpenCL, Metal). */
export function batchForBackend(nBatch: number | undefined, backend: string | undefined): number {
  if (nBatch) return nBatch;
  const fallback: MobileBackend = Platform.OS === 'ios' ? 'metal' : 'cpu';
  const row = MOBILE_BACKEND_ROWS[(backend as MobileBackend) ?? fallback] ?? MOBILE_BACKEND_ROWS[fallback];
  return row.batch;
}
export function hashString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.codePointAt(i) ?? 0;
    // eslint-disable-next-line no-bitwise
    hash = ((hash << 5) - hash) + char;
    // eslint-disable-next-line no-bitwise
    hash = hash & hash;
  }
  return hash.toString(16);
}
export async function ensureSessionCacheDir(cacheDir: string): Promise<void> {
  try {
    if (!await RNFS.exists(cacheDir)) await RNFS.mkdir(cacheDir);
  } catch (e) {
    logger.log('[LLM] Failed to create session cache dir:', e);
  }
}
export function getSessionPath(cacheDir: string, promptHash: string): string {
  return `${cacheDir}/session-${promptHash}.bin`;
}
export interface ModelLoadParams {
  baseParams: object;
  nThreads: number;
  nBatch: number;
  ctxLen: number;
  nGpuLayers: number;
  /** Whether the EFFECTIVE KV cache is f16 (OpenCL/HTP coerce to it regardless of the
   *  user setting). The single source for the memory guard's KV-size estimate — read
   *  this instead of re-deriving from settings.cacheType, which misses the coercion. */
  usesF16Cache: boolean;
  /** The weights are copied into memory (Android repacks them for its CPU), so the whole file
   *  counts against free RAM. False when they are mapped from the file and the OS can page them. */
  copiesWeights: boolean;
  /** Loaded in low-memory mode (see the `lowMemory` load fact). */
  lowMemory: boolean;
}

/**
 * Backends whose native loader coerces the KV cache to f16 regardless of the user's
 * chosen cacheType: OpenCL and HTP (their llama.cpp paths don't support a quantized KV
 * cache). SINGLE source of truth — the loader, the settings display, the "settings
 * changed" diff, and the generation-details recorder must all agree via this, so the UI
 * never shows one cache type while the model ran another.
 */
export function backendForcesF16Cache(backend: string | undefined): boolean {
  return backend === INFERENCE_BACKENDS.OPENCL || (HTP_ENABLED && backend === INFERENCE_BACKENDS.HTP);
}

/** The KV cache type that will ACTUALLY be used, after backend coercion to f16. */
export function effectiveCacheType(backend: string | undefined, requested: string | undefined): string {
  return backendForcesF16Cache(backend) ? 'f16' : (requested || 'q8_0');
}

export function buildModelParams(
  modelPath: string,
  settings: { nThreads?: number; nBatch?: number; contextLength?: number; flashAttn?: boolean; enableGpu?: boolean; gpuLayers?: number; cacheType?: string; inferenceBackend?: string; speculativeDraftMax?: number },
  /** Facts read from the GGUF header and the device at load time. */
  load: {
    fileType?: number | null; totalRamGb?: number; speculative?: SpeculativePlan | null; stateCacheBudgetMb?: number;
    /** Low-memory mode: map the weights from the file and skip the repack, so a model that would not
     *  fit as a copy still loads (slower) and the OS pages it instead of killing the app. */
    lowMemory?: boolean;
    /** Replaces the model's own chat format (chatTemplateOverride). */
    chatTemplate?: string;
  } = {},
): ModelLoadParams {
  const nThreads = settings.nThreads || getOptimalThreadCount();
  const nBatch = batchForBackend(settings.nBatch, settings.inferenceBackend);
  const ctxLen = settings.contextLength || APP_CONFIG.maxContextLength;
  // inferenceBackend takes precedence; fall back to legacy enableGpu flag
  const backend = settings.inferenceBackend;
  // Use flash_attn_type string API (replaces deprecated flash_attn boolean).
  // OpenCL and HTP backends crash with flash attn on — disable for those.
  // CPU (Android/iOS) and Metal both support it; use 'auto' to let llama.cpp decide.
  const gpuBackendIncompatible = backendForcesF16Cache(backend);
  const flash_attn_type = (settings.flashAttn === false || gpuBackendIncompatible) ? 'off' : 'auto';
  const gpuEnabled = backend ? backend !== INFERENCE_BACKENDS.CPU : settings.enableGpu !== false;
  const nGpuLayers = gpuEnabled ? (settings.gpuLayers ?? DEFAULT_GPU_LAYERS) : 0;
  const isFlashAttnEffective = flash_attn_type !== 'off';
  const requestedCache = settings.cacheType || (isFlashAttnEffective ? 'q8_0' : 'f16');
  // OpenCL init on affected Adreno devices can fail when cache_type_k/v are passed.
  // effectiveCacheType coerces OpenCL/HTP to f16 (single source shared with the UI).
  const cacheType = effectiveCacheType(backend, requestedCache);
  const os = Platform.OS === 'android' ? 'android' : 'ios';
  const useMmap = load.lowMemory || mobileUseMmap(os, load.fileType ?? null, load.totalRamGb);
  return {
    baseParams: {
      model: modelPath, use_mlock: false, n_batch: nBatch, n_ubatch: mobileUbatch((backend as MobileBackend) ?? 'cpu', nBatch, ctxLen), n_threads: nThreads,
      // mmap is off on Android for a quant llama.cpp repacks for ARM (read from the GGUF header):
      // the weights are copied into the repacked layout anyway.
      // Low-memory mode maps them and skips the repack instead (no_extra_bufts below).
      use_mmap: useMmap, vocab_only: false, flash_attn_type,
      // Do NOT force kv_unified — let llama.cpp pick it per architecture. Forcing
      // `true` (a marginal single-seq perf tweak) hung gemma3n (gemma-4 E2B/E4B):
      // its interleaved sliding-window + heterogeneous KV layers froze building the
      // unified KV-cache reuse map ("kv_cache: reusing layers"). The engine's
      // per-arch default (false) handles SWA models correctly and keeps GPU/Metal.
      no_extra_bufts: !!load.lowMemory,
      ...(load.chatTemplate ? { chat_template: load.chatTemplate } : {}),
      // Speculative decoding, enabled at CONTEXT CREATION (llama.rn's NativeContextParams) —
      // it changes how the graph is built, so it cannot be toggled per completion. No draft model
      // is named on purpose: MTP models carry their own draft layers, and llama.rn falls back to
      // the target model's embedded ones when `draft` is omitted. A model without MTP weights
      // simply never drafts, so the flag is safe to leave on for models that can't use it.
      // A separately downloaded MTP head is passed as the draft model; llama.cpp's default draft
      // length is 3, and the person may change it.
      ...(load.speculative ? {
        speculative: { enabled: true, type: load.speculative.type },
        spec_draft_n_max: settings.speculativeDraftMax || MOBILE_MTP_DRAFT_TOKENS,
        ...(load.speculative.draftPath ? { model_draft: load.speculative.draftPath } : {}),
      } : {}),
      // The cross-turn KV prefix cache (recurrent/hybrid models), sized by free RAM.
      ...(load.stateCacheBudgetMb !== undefined ? { state_cache_budget_mb: load.stateCacheBudgetMb } : {}),
      ...(backend === INFERENCE_BACKENDS.OPENCL ? {} : { cache_type_k: cacheType, cache_type_v: cacheType }),
    },
    nThreads, nBatch, ctxLen, nGpuLayers,
    // cacheType is already coerced to 'f16' above for OpenCL/HTP; OpenCL also omits the
    // explicit cache params and llama.cpp defaults to f16 — both are captured here.
    usesF16Cache: cacheType === 'f16',
    // Not the same as mmap being off: a phone under 6 GB maps the file and still repacks a copy of it. A Galaxy
    // A52s was killed that way on a 1.8 GB model its check had counted as mapped (Test Lab, 26 Dec 2026).
    copiesWeights: !load.lowMemory && mobileCopiesWeights(os, load.fileType ?? null),
    lowMemory: !!load.lowMemory,
  };
}
export interface ContextInitResult {
  context: LlamaContext;
  gpuAttemptFailed: boolean;
  actualLength: number;
  attemptedGpuLayers: number;
}
/** Timeout for Adreno GPU context init on Android. 8s proved too tight on-device: Adreno 735
 *  first-load OpenCL kernel compilation exceeded it (2026-07-13 20:11 log: "timed out after
 *  8000ms" on a load that succeeded with 24 offloaded layers in an earlier session), silently
 *  downgrading every reload to CPU. 25s was still too tight on an Adreno 750 (S24 Ultra, Test Lab
 *  2026-12-25). The first GPU load after an install compiles the kernels once: 49s on an Adreno 735
 *  (Nord 5) and 27 to 36s on an Adreno 730, then 3 to 7s (2026-12-27), so 60s left a slower phone no
 *  room. The init runs on a native thread (no ANR exposure). It must stay well under the 120s a whole
 *  model load gets (activeModelService.loadTextModel), so a hung driver still leaves time for the CPU. */
const GPU_INIT_TIMEOUT_MS = 90000;
/** Timeout for HTP/NPU context init -- DSP firmware load takes longer than Adreno. */
const HTP_INIT_TIMEOUT_MS = 30000;
/** iOS Metal init timeout. Larger than Android's because a legit large-model
 *  Metal setup takes longer — but bounded, so a Metal graph that HANGS (e.g.
 *  gemma3n froze indefinitely at kv-cache/graph construction) falls back to CPU
 *  instead of spinning the loader forever. */
const GPU_INIT_TIMEOUT_MS_IOS = 45000;
/** Race a promise against a timeout; rejects with descriptive error on expiry. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
/** Safely release a context, swallowing errors (used during fallback cleanup). */
async function safeRelease(ctx: LlamaContext | null): Promise<void> {
  if (!ctx) return;
  try { await ctx.release(); } catch (e) { logger.warn('[LLM] Error releasing context during fallback:', e); }
}
/** The bounded time a GPU/HTP context init may take before we fall back to CPU.
 *  Platform/backend only changes the DURATION (data) — the timeout policy itself
 *  is uniform. */
function gpuInitTimeoutMs(isHtp: boolean): number {
  if (isHtp) return HTP_INIT_TIMEOUT_MS;            // Android HTP/NPU
  return Platform.OS === 'ios' ? GPU_INIT_TIMEOUT_MS_IOS : GPU_INIT_TIMEOUT_MS;
}
/**
 * Race a GPU/HTP context init against a timeout so a HUNG backend (an iOS Metal
 * graph that never returns, an Android Adreno ANR) falls back to CPU instead of
 * spinning the loader forever. This applies on EVERY platform — the only
 * platform/backend difference is the timeout duration (see gpuInitTimeoutMs).
 * Previously it was gated to Android, which is exactly why a hung iOS Metal load
 * (e.g. gemma3n freezing at kv-cache/graph construction) had no escape hatch.
 */
async function tryGpuInit(promise: Promise<LlamaContext>, nGpuLayers: number, isHtp: boolean = false): Promise<LlamaContext> {
  if (nGpuLayers <= 0) return promise; // pure-CPU init — nothing to time out
  const timeoutMs = gpuInitTimeoutMs(isHtp);
  let timedOut = false;
  promise.then(ctx => { if (timedOut) safeRelease(ctx); }).catch(() => {});
  try { return await withTimeout(promise, timeoutMs, isHtp ? 'HTP context init' : 'GPU context init'); }
  catch (e) { timedOut = true; throw e; }
}

/** Try the selected accelerator, a supported GPU fallback, then CPU. */
const isOnHtp = (params: object): boolean =>
  HTP_ENABLED && !!(params as { devices?: string[] }).devices?.some(device => device.startsWith('HTP'));

/** The settings the engine loads a model with. A chat, the speed test and its separate process (chipProbe) all load
 *  with these, so what was measured is what a chat gets. */
export async function engineLoadParams(params: object, contextLength: number, nGpuLayers: number): Promise<Record<string, unknown>> {
  const devices = isOnHtp(params) && nGpuLayers > 0 ? {} : await hardwareService.loadDevices(nGpuLayers);
  return { ...params, ...devices, n_ctx: contextLength, n_gpu_layers: nGpuLayers };
}

export async function initContextWithFallback(
  params: object,
  contextLength: number,
  nGpuLayers: number,
  fallbackGpuLayers: number = 0,
): Promise<ContextInitResult> {
  const modelPath = (params as any).model || 'unknown';
  const isHtp = isOnHtp(params);
  // Capture llama.cpp's own log so a load failure surfaces its REAL reason
  // (missing tensor / unknown architecture / wrong size) instead of rnllama's
  // opaque "Failed to load model". Reset the buffer for this attempt.
  ensureNativeLogCapture();
  resetNativeLogCapture();
  logger.log(`[LLM] initContextWithFallback: model=${modelPath}, ctx=${contextLength}, gpuLayers=${nGpuLayers}${isHtp ? ', backend=HTP' : ''}`);
  logger.log(`[WIRE-LLAMA-LOAD] ${JSON.stringify({ modelPath, contextLength, nGpuLayers, isHtp, params: { ...(params as Record<string, unknown>), model: undefined } })}`); // [WIRE] settings→native model-load config
  let gpuAttemptFailed = false;
  try {
    logger.log(`[LLM] Attempt 1/2: ${isHtp ? 'HTP' : 'GPU'} init (ctx=${contextLength}, gpu_layers=${nGpuLayers})`);
    const gpuInitPromise = initLlama(await engineLoadParams(params, contextLength, nGpuLayers) as any);
    const context = await tryGpuInit(gpuInitPromise, nGpuLayers, isHtp);
    if (nGpuLayers > 0 && chipMissing(context, isHtp)) {
      // The chip asked for was not there, so llama.rn resolved the list to its CPU entry. The context
      // works, on the CPU: report it as the failed accelerator attempt it is, so the chat says so.
      logger.warn(`[LLM] ${isHtp ? 'HTP' : 'GPU'} requested but no such device was available (context devices: ${JSON.stringify((context as unknown as { devices?: unknown }).devices ?? [])}) — running on CPU`);
      return { context, gpuAttemptFailed: true, actualLength: contextLength, attemptedGpuLayers: 0 };
    }
    logger.log(`[LLM] ${nGpuLayers > 0 ? (isHtp ? 'HTP' : 'GPU') : 'CPU'} init succeeded`);
    return { context, gpuAttemptFailed, actualLength: contextLength, attemptedGpuLayers: nGpuLayers };
  } catch (gpuError: any) {
    const gpuMsg = gpuError?.message || String(gpuError);
    if (nGpuLayers > 0) {
      logger.warn(`[LLM] Attempt 1/2 failed (GPU): ${gpuMsg}`);
      gpuAttemptFailed = true;
    } else {
      logger.warn(`[LLM] Attempt 1/2 failed (no GPU requested): ${gpuMsg}`);
    }
    if (isHtp && nGpuLayers > 0 && fallbackGpuLayers > 0) {
      const gpuParams = { ...(params as Record<string, unknown>) };
      delete gpuParams.devices;
      delete gpuParams.cache_type_k;
      delete gpuParams.cache_type_v;
      try {
        logger.warn('[LLM] NPU initialization failed; trying the supported GPU backend');
        const context = await tryGpuInit(initLlama(await engineLoadParams(gpuParams, contextLength, fallbackGpuLayers) as any), fallbackGpuLayers);
        return { context, gpuAttemptFailed: false, actualLength: contextLength, attemptedGpuLayers: fallbackGpuLayers };
      } catch (fallbackError) {
        logger.warn('[LLM] GPU fallback failed:', fallbackError);
      }
    }
    try {
      logger.log(`[LLM] Attempt 2/2: CPU init (ctx=${contextLength}, gpu_layers=0)`);
      // Strip devices — HTP requires n_gpu_layers > 0; CPU fallback must not request it
      const cpuParams = { ...(params as Record<string, unknown>) };
      delete cpuParams.devices;
      const context = await initLlama({ ...cpuParams, ...loadDevices(0), n_ctx: contextLength, n_gpu_layers: 0 } as any);
      logger.log('[LLM] CPU init succeeded');
      return { context, gpuAttemptFailed, actualLength: contextLength, attemptedGpuLayers: 0 };
    } catch (cpuError: any) {
      const cpuMsg = cpuError?.message || String(cpuError);
      logger.warn(`[LLM] Attempt 2/2 failed (CPU, ctx=${contextLength}): ${cpuMsg}`);
      const nativeReason = recentNativeLog();
      logger.error(`[LLM] Both init attempts failed for model: ${modelPath}`);
      logger.error(`[LLM] Error chain — GPU: "${gpuMsg}" | CPU: "${cpuMsg}"`);
      const nativeSuffix = nativeReason ? `\n\nllama.cpp: ${nativeReason}` : '';
      throw loadFailure(contextLength, `GPU: ${gpuMsg} | CPU: ${cpuMsg}${nativeSuffix}`);
    }
  }
}
export interface GpuInfo {
  gpuEnabled: boolean;
  gpuReason: string;
  /** The engine was asked for the GPU, would not run this model there, and loaded it on the CPU. */
  engineMovedToCpu: boolean;
  gpuDevices: string[];
  activeGpuLayers: number;
  gpuAttemptFailed: boolean;
}

export function captureGpuInfo(
  context: LlamaContext,
  gpuAttemptFailed: boolean,
  nGpuLayers: number,
): GpuInfo {
  const nativeGpuAvailable = context.gpu ?? false;
  const rawReason = String((context as any).reasonNoGPU ?? '');
  const gpuReason = rawReason.replace(ENGINE_CPU_REASON_PREFIX, '');
  // The engine moved the model to the CPU itself when it says so: gpuFallbackFrom, or its "Ran on the CPU: " reason
  // (an engine whose JS layer predates gpuFallbackFrom still sends the reason).
  const engineMovedToCpu = !!(context as any).gpuFallbackFrom || ENGINE_CPU_REASON_PREFIX.test(rawReason);
  const gpuDevices = (context as any).devices ?? [];
  // The layers asked for are not on the GPU when the engine says it is not using one.
  const activeGpuLayers = gpuAttemptFailed || !nativeGpuAvailable ? 0 : nGpuLayers;
  const gpuEnabled = activeGpuLayers > 0;
  return { gpuEnabled, gpuReason, engineMovedToCpu, gpuDevices, activeGpuLayers, gpuAttemptFailed };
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
    ? 'GPU unavailable - its initialization failed or timed out. Running on CPU.'
    : 'GPU unavailable on this device - running on CPU.';
}
export function supportsNativeThinking(context: LlamaContext | null): boolean {
  if (!context) return false;
  try {
    // Thinking capability comes SOLELY from the model's own chat_template emitting reasoning
    // delimiters (<think>, Gemma/Qwen channels) or exposing the enable_thinking kwarg — the same
    // single-source predicate remote capability probing uses (templateEmitsReasoning). It is NEVER
    // derived from whether Jinja renders: a model with a perfectly valid Jinja template but no
    // reasoning markers (e.g. Mistral 7B, which has a tool-use template) does NOT think, yet the old
    // `isJinjaSupported() → true` short-circuit falsely surfaced the Thinking toggle for it. Covers
    // both jinja-supported and OD7 jinja-unsupported reasoning models: both carry the template here.
    const metadata = (context as any)?.model?.metadata;
    const template = metadata?.['tokenizer.chat_template'] ?? metadata?.chat_template;
    return templateEmitsReasoning(typeof template === 'string' ? template : undefined);
  } catch {
    return false;
  }
}
export function buildThinkingCompletionParams(enableThinking: boolean, isGemma4: boolean = false, reasoningBudget?: number, maxTokens?: number): { enable_thinking: boolean; reasoning_format: 'none' | 'auto' | 'deepseek'; thinking_budget_tokens?: number } {
  if (!enableThinking) return { enable_thinking: false, reasoning_format: 'none' };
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
  return { enable_thinking: true, reasoning_format: isGemma4 ? 'auto' : 'deepseek', ...thinkingBudgetPayload(true, budget) };
}
export function getStreamingDelta(nextValue: string | undefined, previousValue: string): string | undefined {
  if (!nextValue) return undefined;
  if (!previousValue) return nextValue;
  return nextValue.startsWith(previousValue) ? nextValue.slice(previousValue.length) || undefined : nextValue;
}

/** Reads the model's trained context length from metadata, or null if unavailable. */
export function getModelMaxContext(context: LlamaContext): number | null {
  try {
    return modelMaxContextFromMetadata((context as any).model?.metadata);
  } catch {
    return null;
  }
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
export function logContextMetadata(context: LlamaContext, contextLength: number): void {
  const maxModelCtx = getModelMaxContext(context);
  if (maxModelCtx == null) return;
  logger.log(`[LLM] Model trained context: ${maxModelCtx}, using: ${contextLength}`);
  if (contextLength > maxModelCtx) logger.warn(`[LLM] Requested context (${contextLength}) exceeds model max (${maxModelCtx})`);
}
export interface MultimodalInitResult {
  initialized: boolean;
  support: MultimodalSupport;
}
export async function initMultimodal(
  context: LlamaContext,
  mmProjPath: string,
  useGpuForClip: boolean,
): Promise<MultimodalInitResult> {
  const noSupport: MultimodalInitResult = { initialized: false, support: { vision: false, audio: false } };
  try {
    const success = await context.initMultimodal({ path: mmProjPath, use_gpu: useGpuForClip });
    if (!success) {
      logger.warn('[LLM] initMultimodal returned false - mmproj may be incompatible with model');
      return noSupport;
    }
    let support: MultimodalSupport = { vision: true, audio: false };
    try {
      const s = await context.getMultimodalSupport();
      support = { vision: s?.vision || true, audio: s?.audio || false };
    } catch {
      // getMultimodalSupport not available, keep defaults
    }
    logger.log('[LLM] Multimodal initialized successfully, vision:', support.vision);
    return { initialized: true, support };
  } catch (error: any) {
    logger.error('[LLM] Multimodal init exception:', error?.message || error);
    return noSupport;
  }
}
export async function checkContextMultimodal(context: LlamaContext): Promise<MultimodalSupport> {
  try {
    // @ts-ignore - llama.rn may have this method
    if (typeof context.getMultimodalSupport === 'function') {
      const s = await context.getMultimodalSupport();
      return { vision: s?.vision || false, audio: s?.audio || false };
    }
  } catch {
    logger.log('Multimodal support check not available');
  }
  return { vision: false, audio: false };
}
export async function estimateTokens(context: LlamaContext, text: string): Promise<number> {
  try {
    return (await context.tokenize(text)).tokens?.length || 0;
  } catch {
    return Math.ceil(text.length / 4);
  }
}
export async function fitMessagesInBudget(
  context: LlamaContext,
  messages: Message[],
  budget: number,
): Promise<Message[]> {
  const result: Message[] = [];
  let remaining = budget;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const msg = messages[i];
    let tokens: number;
    try {
      tokens = ((await context.tokenize(msg.content)).tokens?.length || 0) + 10;
    } catch {
      tokens = Math.ceil(msg.content.length / 4) + 10;
    }
    if (tokens <= remaining) {
      result.unshift(msg);
      remaining -= tokens;
    } else if (result.length === 0) {
      result.unshift(msg);
      break;
    } else {
      break;
    }
  }
  return result;
}
// Pure GPU hardware rules live in their own module and need no engine.
export { BYTES_PER_GB, getGpuLayersForDevice } from './llmDeviceLimits';
export { validateModelFile, checkMemoryForModel, safeCompletion, resolveSafeContext } from './llmSafetyChecks';
const STOP_TOKENS = ['</s>', '<|end|>', '<|eot_id|>'];
export function buildCompletionParams(settings: {
  maxTokens?: number; temperature?: number; topP?: number; repeatPenalty?: number;
}, options?: { disableCtxShift?: boolean }): Record<string, any> {
  const requestedMaxTokens = Math.max(1, Math.floor(settings.maxTokens || RESPONSE_RESERVE));
  return {
    // Do not impose a second app-owned output ceiling. The setting surface already
    // uses the model's context maximum; llama.rn owns the actual per-turn fit.
    n_predict: requestedMaxTokens,
    temperature: settings.temperature ?? 0.7,
    top_k: 40,
    top_p: settings.topP ?? 0.95,
    penalty_repeat: settings.repeatPenalty ?? 1.1,
    stop: STOP_TOKENS,
    ctx_shift: options?.disableCtxShift ? false : true,
  };
}
/** Device shape of a finished llama.rn completion — the fields that say WHY it stopped. */
export interface CompletionEndFields {
  interrupted?: boolean;
  stopped_eos?: boolean;
  stopped_word?: boolean | string;
  stopped_limit?: number | boolean;
  truncated?: boolean;
  context_full?: boolean;
  tokens_evaluated?: number;
  tokens_predicted?: number;
}

/**
 * WHY a llama completion stopped — the ONE verdict every llama path reads.
 * - 'stopped': the user's Stop (interrupted:true, stopped_eos:false) — never a cut-off.
 * - 'token-limit': the n_predict cap (B15).
 * - 'context-full': no room left in the context window.
 * - 'finished': EOS or a stop word.
 * - 'ended-early': none of those. llama.rn ends a completion this way when the backend fails a decode
 *   (iOS forbids Metal work in background: ggml-metal sets has_error, rn-completion sets
 *   has_next_token=false). That error is sticky on the context, so its next completions are empty.
 * A result without a boolean stopped_eos is not native-shaped and reads as 'finished' (never guess).
 */
export type CompletionEnd = 'finished' | 'token-limit' | 'stopped' | 'context-full' | 'ended-early';

export function completionEnd(cr: CompletionEndFields | null | undefined, contextLength?: number): CompletionEnd {
  if (!cr || typeof cr !== 'object') return 'finished';
  if (cr.interrupted === true) return 'stopped';
  if (cr.stopped_limit === 1 || cr.stopped_limit === true || cr.truncated === true) return 'token-limit';
  if (cr.context_full === true) return 'context-full';
  if (cr.stopped_eos === true || !!cr.stopped_word) return 'finished';
  if (typeof cr.stopped_eos !== 'boolean') return 'finished';
  // With ctx_shift off, llama.rn stops at a full window without setting context_full.
  const used = (cr.tokens_evaluated ?? 0) + (cr.tokens_predicted ?? 0);
  if (contextLength && used >= contextLength - 1) return 'context-full';
  return 'ended-early';
}
export function recordGenerationStats(
  startTime: number,
  firstTokenMs: number,
  tokenCount: number,
): LLMPerformanceStats {
  const elapsed = (Date.now() - startTime) / 1000;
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
