import { Platform } from 'react-native';
import { initLlama, type LlamaContext } from 'llama.rn';
import {
  BENCH_QUESTION,
  MOBILE_BACKEND_ROWS,
  MOBILE_DEVICE_ROWS,
  classifyMobileDevice,
  fastestBenchedBackend,
  liteRtNpuSocOf,
  planMobileFastestSettings,
  wrongBenchedBackends,
  type BackendBenchResult,
  type MobileBackend,
  type MobileDevice,
} from '@offgrid/models';
import logger from '../utils/logger';
import { useAppStore } from '../stores/appStore';
import type { DownloadedModel, InferenceBackend } from '../types';
import { hardwareService } from './hardware';
import { buildModelParams } from './llmHelpers';
import { readModelFileType } from './modelHeader';
import { modelResidencyManager } from './modelResidency';
import { activeModelService } from './activeModelService';
import { llmPlacement, placeOtherModalities } from './modalityPlacement';
import { savePlacements, type ModalityPlacement } from './modalityBackends';
import { measureTensorNpu, tensorVerdictLine } from './tensorNpuBench';

/**
 * "Use fastest settings" on a phone: gather the device facts, measure each backend the device
 * class may run, and write the shared table's answer into settings. The rules live in
 * @offgrid/models (planMobileFastestSettings); this is the IO around them.
 */

/** The whole benchmark stops after this long; a backend not reached by then counts as failed. */
const BENCHMARK_BUDGET_MS = 60_000;
/** A short prompt read and a short generation: enough to rank backends, cheap enough to repeat. */
const BENCH_PROMPT_TOKENS = 64;
const BENCH_GENERATED_TOKENS = 16;
/** Room for BENCH_QUESTION, a page of about 450 tokens. */
const BENCH_CONTEXT = 1024;

async function readMobileDevice(): Promise<MobileDevice> {
  const [info, acceleration] = await Promise.all([
    hardwareService.getDeviceInfo(),
    hardwareService.getAccelerationCapability(),
  ]);
  return {
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    totalRamGb: info.totalMemory / 1024 ** 3,
    hasNpu: acceleration.hasNpu,
    // Any GPU the engine can use: Adreno, or another through Vulkan. Both are measured the same way.
    hasAdreno: acceleration.hasGpu,
  };
}

/** Settles with the promise, or rejects at the deadline or on Cancel, whichever comes first. */
function withDeadline<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  let onAbort: () => void = () => {};
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`benchmark step timed out after ${ms}ms`)), ms);
    onAbort = () => reject(new Error('benchmark cancelled'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort);
  });
  return Promise.race([promise, stop]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  });
}

/** Load the model on one backend, measure generation speed, ask it one question, release it. No speed on any failure. */
async function benchOne(modelPath: string, backend: MobileBackend, fileType: number | null, remainingMs: number, signal?: AbortSignal): Promise<BackendBenchResult> {
  const failed: BackendBenchResult = { backend, tokensPerSecond: null };
  const { baseParams } = buildModelParams(
    modelPath,
    { inferenceBackend: backend, nThreads: await hardwareService.getRecommendedThreadCount(), contextLength: BENCH_CONTEXT },
    { fileType },
  );
  const params = {
    ...baseParams,
    n_ctx: BENCH_CONTEXT,
    n_gpu_layers: backend === 'cpu' ? 0 : 99,
    ...await hardwareService.loadDevices(backend === 'cpu' ? 0 : 99),
    ...(backend === 'htp' ? { devices: ['HTP0'] } : {}),
  };
  const deadline = Date.now() + remainingMs;
  const contextPromise = initLlama(params as Parameters<typeof initLlama>[0]);
  let context: LlamaContext | null = null;
  try {
    context = await withDeadline(contextPromise, remainingMs, signal);
    const result = await withDeadline(
      context.bench(BENCH_PROMPT_TOKENS, BENCH_GENERATED_TOKENS, 1, 1),
      Math.max(1, deadline - Date.now()),
      signal,
    );
    // A backend that silently fell back to the CPU did not run where we asked.
    if (backend !== 'cpu' && result.nGpuLayers <= 0) return failed;
    const reply = await withDeadline(
      context.completion({ prompt: BENCH_QUESTION.prompt, n_predict: BENCH_QUESTION.tokens, temperature: 0 }),
      Math.max(1, deadline - Date.now()),
      signal,
    );
    return { backend, tokensPerSecond: result.speedTg, answer: reply.text };
  } catch (error) {
    logger.warn(`[SPEED] ${backend} benchmark failed:`, error);
    // A load still in flight after the deadline is released when it lands.
    if (!context) contextPromise.then(late => late.release()).catch(() => {});
    return failed;
  } finally {
    if (context) await context.release().catch(() => {});
  }
}

/**
 * Measure each backend the device class may run, within the budget. The text model is unloaded
 * first and the measuring runs under the residency lock, so no other load can overlap it.
 */
async function benchmarkBackends(
  modelPath: string,
  backends: readonly MobileBackend[],
  signal?: AbortSignal,
  budgetMs: number = BENCHMARK_BUDGET_MS,
): Promise<BackendBenchResult[]> {
  await activeModelService.unloadTextModel(true);
  return modelResidencyManager.runExclusive('benchmark:backends', async () => {
    const fileType = await readModelFileType(modelPath);
    const deadline = Date.now() + budgetMs;
    const results: BackendBenchResult[] = [];
    for (const backend of backends) {
      const remaining = deadline - Date.now();
      if (signal?.aborted || remaining <= 0) {
        results.push({ backend, tokensPerSecond: null });
        continue;
      }
      const result = await benchOne(modelPath, backend, fileType, remaining, signal);
      const measured = result.tokensPerSecond === null ? 'failed' : `${result.tokensPerSecond.toFixed(1)} tok/s, answered ${JSON.stringify(result.answer)}`;
      logger.log(`[SPEED] ${backend}: ${measured}`);
      results.push(result);
    }
    return results;
  });
}

export interface FastestSettingsOutcome {
  backend: MobileBackend;
  /** False when the run was cancelled: nothing was written. */
  applied: boolean;
  /** Where every installed modality runs now, for the one-line summary. */
  placements: ModalityPlacement[];
  /** Each chip's measured speed, when a Tensor NPU build was measured against the CPU. */
  detail?: string;
}

/** A Tensor NPU load maps a 1-3 GB file (about a minute on a Pixel 8), then two replies; the CPU leg the same. */
const TENSOR_LEG_BUDGET_MS = 120_000;

/**
 * Fastest settings for a model compiled for this phone's Tensor NPU: it runs on the NPU or nowhere,
 * so the run measures it there against the same base model on the CPU and reports both. Nothing
 * about llama.cpp changes; the other modalities are placed as on any phone.
 */
async function applyTensorNpuFastest(model: DownloadedModel, signal?: AbortSignal): Promise<FastestSettingsOutcome> {
  const backend = (useAppStore.getState().settings.inferenceBackend ?? 'cpu') as MobileBackend;
  await activeModelService.unloadTextModel(true);
  const verdict = await modelResidencyManager.runExclusive('benchmark:tensor-npu', async () =>
    measureTensorNpu(
      model,
      useAppStore.getState().downloadedModels,
      async twin => benchOne(twin.filePath, 'cpu', await readModelFileType(twin.filePath), TENSOR_LEG_BUDGET_MS, signal),
      signal,
    ));
  if (signal?.aborted) return { backend, applied: false, placements: [] };
  const detail = tensorVerdictLine(verdict);
  const others = await placeOtherModalities(signal);
  if (!signal?.aborted) savePlacements(others);
  // The text model runs on the NPU or nowhere (its file is NPU bytecode). Say so only when the NPU
  // leg ran there and answered right; otherwise the card shows the measured line alone.
  const npuLeg = verdict.results.find(result => result.backend === 'npu');
  const npuRan = npuLeg?.ranOn === 'npu' && npuLeg.tokensPerSecond !== null && !verdict.wrong.includes('npu');
  const llm: ModalityPlacement[] = npuRan ? [{ modality: 'llm', place: 'npu', engine: 'litert-lm', reason: detail }] : [];
  logger.log(`[SPEED] fastest settings applied: llm=${npuRan ? 'npu' : 'not placed'} (${detail}) ${others.map(item => [item.modality, item.place].join('=')).join(' ')}`);
  return { backend, applied: true, placements: [...llm, ...others], detail };
}

/**
 * Apply the fastest settings. When a model file is given and the device has more than one backend
 * to choose from, the backends are measured first. Writes every setting the table owns; the person
 * can change any of them afterwards, and a later run is again their own explicit choice.
 */
export async function applyFastestSettings(opts: { modelPath?: string; signal?: AbortSignal } = {}): Promise<FastestSettingsOutcome> {
  const { downloadedModels, activeModelId } = useAppStore.getState();
  const active = downloadedModels.find(model => model.id === activeModelId);
  if (active?.engine === 'litert' && liteRtNpuSocOf(active.fileName) !== null) return applyTensorNpuFastest(active, opts.signal);
  const device = await readMobileDevice();
  const row = MOBILE_DEVICE_ROWS[classifyMobileDevice(device)];
  let benched: MobileBackend | null = useAppStore.getState().speedBenchmarkBackend ?? null;
  if (opts.modelPath && row.benchBackends.length > 1) {
    const results = await benchmarkBackends(opts.modelPath, row.benchBackends, opts.signal);
    if (opts.signal?.aborted) return { backend: row.defaultBackend, applied: false, placements: [] };
    benched = fastestBenchedBackend(results, row.defaultBackend);
    const { wrongAnswerBackends, setSpeedBenchmark } = useAppStore.getState();
    // A chip this run got no answer from keeps the verdict it had.
    const unanswered = wrongAnswerBackends.filter(id => !results.some(r => r.backend === id && r.answer !== undefined));
    setSpeedBenchmark(benched as InferenceBackend, [...unanswered, ...(wrongBenchedBackends(results) as InferenceBackend[])]);
  }
  const plan = planMobileFastestSettings({
    device,
    coreValues: [],
    freeRamMb: 0,
    modelFileType: null,
    benchedBackend: benched,
  });
  useAppStore.getState().updateSettings({
    inferenceBackend: plan.backend as InferenceBackend,
    // Threads and batch stay automatic: the load path resolves them from the same table.
    nThreads: 0,
    nBatch: 0,
    // A guarded backend (HTP, OpenCL) forces flash attention off and f16 at load; keep the stored
    // preference as it is so a later switch to the CPU still gets the fast defaults.
    ...(MOBILE_BACKEND_ROWS[plan.backend].quantizedKv ? { flashAttn: plan.flashAttn, cacheType: plan.kvCacheType } : {}),
    speculativeDecoding: plan.mtp,
    speculativeMode: 'mtp',
    speculativeDraftMax: plan.mtpDraftTokens,
  });
  // Every other installed modality: measured (search) or decided by what its engine runs here.
  const others = await placeOtherModalities(opts.signal);
  const placements = [llmPlacement(plan.backend), ...others];
  if (!opts.signal?.aborted) savePlacements(placements);
  const summary = placements.map(item => [item.modality, item.place].join('=')).join(' ');
  logger.log(`[SPEED] fastest settings applied: ${summary}`);
  return { backend: plan.backend, applied: true, placements };
}
