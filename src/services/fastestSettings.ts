import { Platform } from 'react-native';
import { initLlama, type LlamaContext } from 'llama.rn';
import {
  BENCH_QUESTION,
  MOBILE_BACKEND_ROWS,
  MOBILE_DEVICE_ROWS,
  classifyMobileDevice,
  compareWithCpu,
  fastestBenchedBackend,
  liteRtBaseKey,
  liteRtGpuTwin,
  liteRtNpuSocOf,
  planMobileFastestSettings,
  unmeasuredBenchedBackends,
  wrongBenchedBackends,
  type BackendBenchResult,
  type MobileBackend,
  type MobileDevice,
  type TokenScore,
} from '@offgrid/models';
import logger from '../utils/logger';
import { useAppStore, waitForAppStateSaved } from '../stores/appStore';
import { appBuildLabel } from '../utils/appVersion';
import { chipsMeasuredFor } from '../utils/measuredChips';
import type { DownloadedModel, InferenceBackend } from '../types';
import { hardwareService } from './hardware';
import { buildModelParams, HTP_DEVICES } from './llmHelpers';
import { readModelFileType } from './modelHeader';
import { readFixedText } from './chipCheck';
import { canTryChipsApart, tryChipApart } from './chipProbe';
import { acceleratorDied } from './acceleratorCrashes';
import { modelResidencyManager } from './modelResidency';
import { activeModelService } from './activeModelService';
import { llmPlacement, placeOtherModalities } from './modalityPlacement';
import { savePlacements, type ModalityPlacement } from './modalityBackends';
import { getCuratedLiteRTEntry } from './curatedLiteRTRegistry';
import { benchLiteRT, measureTensorNpu, READ_PROMPT, SPEED_PROMPT, SPEED_REPLY_TOKENS, tensorBaseModelName, tensorVerdictLine } from './tensorNpuBench';

/**
 * "Use fastest settings" on a phone: gather the device facts, measure each backend the device
 * class may run, and write the shared table's answer into settings. The rules live in
 * @offgrid/models (planMobileFastestSettings); this is the IO around them.
 */

/**
 * Each chip gets this long, loading included. The first GPU load compiles the engine's kernels (48 s on a Nord 5),
 * and a Tensor NPU load maps a 1-3 GB file (about a minute on a Pixel 8). One minute shared by every chip left the
 * GPU no time to answer, and the app then said it had stopped (28 Dec 2026).
 */
const CHIP_BUDGET_MS = 180_000;
/** A short prompt read and a short generation: enough to rank backends, cheap enough to repeat. */
const BENCH_PROMPT_TOKENS = 64;
const BENCH_GENERATED_TOKENS = 16;
/** Room for the fixed text both chips read, about 490 tokens. */
const BENCH_CONTEXT = 1024;

/** The chips worth trying here; which of them is right for a model is found by measuring. */
async function readMobileDevice(): Promise<MobileDevice> {
  const [info, acceleration] = await Promise.all([hardwareService.getDeviceInfo(), hardwareService.getChipsToTry(canTryChipsApart())]);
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

type ChipResult = BackendBenchResult & { steps?: TokenScore[][]; prompts?: string[] };

/** Load the model on one backend, measure its speed, take its scores for the fixed text, release it. No speed on any failure. */
async function benchOne(modelPath: string, backend: MobileBackend, fileType: number | null, remainingMs: number, signal?: AbortSignal): Promise<ChipResult> {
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
    const { steps, prompts, readTokensPerSecond } = await withDeadline(readFixedText(context, signal), Math.max(1, deadline - Date.now()), signal);
    return { backend, tokensPerSecond: result.speedTg, readTokensPerSecond, steps, prompts };
  } catch (error) {
    logger.warn(`[SPEED] ${backend} benchmark failed:`, error);
    // A load still in flight after the deadline is released when it lands. Stopped by someone who wants a
    // model now, it is waited for: handing over the lock first would put two models in memory.
    if (!context) {
      const landed = contextPromise.then(late => late.release()).catch(() => {});
      if (signal?.aborted) await withDeadline(landed, Math.max(1, deadline - Date.now())).catch(() => {});
    }
    return failed;
  } finally {
    if (context) await context.release().catch(() => {});
  }
}

/**
 * A chip can take the whole app down while it is measured (v0.0.136 on an Adreno 735: killed by the system, with
 * no error to catch). So the chip is saved as being measured first, and the next launch finds that note.
 */
async function rememberingACrash<T>(backend: MobileBackend, measure: () => Promise<T>): Promise<T> {
  const { setMeasuringBackend } = useAppStore.getState();
  if (backend === 'cpu') return measure();
  setMeasuringBackend({ backend: backend as InferenceBackend, build: appBuildLabel() });
  await waitForAppStateSaved();
  try {
    return await measure();
  } finally {
    setMeasuringBackend(null);
  }
}

/** The same try in a process of its own, reading what the CPU read: whatever the chip's driver does, the app stays open. */
async function benchApart(modelPath: string, backend: MobileBackend, fileType: number | null, prompts: string[], signal?: AbortSignal): Promise<ChipResult> {
  const { baseParams } = buildModelParams(
    modelPath,
    { inferenceBackend: backend, nThreads: await hardwareService.getRecommendedThreadCount(), contextLength: BENCH_CONTEXT },
    { fileType },
  );
  const { n_batch, n_ubatch, n_threads, use_mmap } = baseParams as { n_batch: number; n_ubatch: number; n_threads: number; use_mmap: boolean };
  const gpu = (await hardwareService.loadDevices(99)).devices ?? [];
  const result = await tryChipApart({
    modelPath, prompts, devices: backend === 'htp' ? HTP_DEVICES : gpu, contextSize: BENCH_CONTEXT,
    batch: n_batch, microBatch: n_ubatch, threads: n_threads, useMmap: use_mmap,
  }, CHIP_BUDGET_MS, signal);
  if ('steps' in result) return { backend, tokensPerSecond: result.tokensPerSecond, readTokensPerSecond: result.readTokensPerSecond, steps: result.steps };
  if ('crashed' in result) {
    logger.warn(`[SPEED] ${backend} crashed while it was tried; the app stayed open`);
    await acceleratorDied(backend as InferenceBackend, modelPath);
  } else logger.warn(`[SPEED] ${backend} could not be tried: ${result.error}`);
  return { backend, tokensPerSecond: null };
}

/** The chip's scores beside the CPU's. Without the CPU's there is nothing to compare with, so it counts as not measured. */
function compared(result: ChipResult, cpu: ChipResult | undefined): BackendBenchResult {
  const { steps, prompts: _read, ...speeds } = result;
  if (result.backend === 'cpu' || speeds.tokensPerSecond === null) return speeds;
  const agreement = compareWithCpu(cpu?.steps ?? [], steps ?? []);
  return agreement ? { ...speeds, agreement } : { ...speeds, tokensPerSecond: null };
}

function measuredLine({ tokensPerSecond, readTokensPerSecond, agreement }: BackendBenchResult): string {
  if (tokensPerSecond === null) return 'failed';
  const speeds = `${tokensPerSecond.toFixed(1)} tok/s, read ${readTokensPerSecond?.toFixed(0) ?? '?'} tok/s`;
  if (!agreement) return speeds;
  const { agrees, sameWord, meanKl, maxKl, steps } = agreement;
  return `${speeds}, ${agrees ? 'matches the CPU' : 'WRONG'}: same word ${(sameWord * 100).toFixed(0)}%, KL mean ${meanKl.toFixed(4)} max ${maxKl.toFixed(4)} over ${steps} steps`;
}

/**
 * The CPU first, then each chip in the order it is expected to be fastest (NPU, GPU), until one computes the
 * same as the CPU and finishes a turn sooner. Each has its own budget. The text model is unloaded first and the
 * measuring runs under the residency lock, so no other load can overlap it.
 */
async function benchmarkBackends(
  modelPath: string,
  backends: readonly MobileBackend[],
  signal?: AbortSignal,
  onWanted?: () => void,
): Promise<BackendBenchResult[]> {
  await activeModelService.unloadTextModel(true);
  return modelResidencyManager.runExclusive('benchmark:backends', async () => {
    const fileType = await readModelFileType(modelPath);
    const results: BackendBenchResult[] = [];
    let cpu: ChipResult | undefined;
    for (const backend of backends) {
      if (signal?.aborted) break;
      const apart = backend !== 'cpu' && canTryChipsApart();
      if (apart && !cpu?.prompts) break; // Nothing to compare a chip with.
      const ran = apart
        ? await benchApart(modelPath, backend, fileType, cpu!.prompts!, signal)
        : await rememberingACrash(backend, () => benchOne(modelPath, backend, fileType, CHIP_BUDGET_MS, signal));
      if (backend === 'cpu') cpu = ran;
      const result = compared(ran, cpu);
      logger.log(`[SPEED] ${backend}: ${measuredLine(result)}`);
      results.push(result);
      if (backend !== 'cpu' && fastestBenchedBackend(results, 'cpu') === backend) break;
    }
    return results;
  }, onWanted);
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

/** READ_PROMPT (about 1,000 tokens) and its short answer, or the bench question, with room to spare. */
const TENSOR_TWIN_CONTEXT = 2048;

/**
 * A GGUF on llama.cpp, timed as a LiteRT leg is: llama.cpp's own timings of the same SPEED_PROMPT reply
 * (writing speed) and READ_PROMPT (first word), then the shared question. The CPU leg for a Tensor build,
 * or the llama.cpp leg against a LiteRT GPU build of the same model, on the chip llama.cpp was benched fastest on.
 */
async function benchGgufTwin(modelPath: string, fileType: number | null, remainingMs: number, signal?: AbortSignal, backend: MobileBackend = 'cpu'): Promise<BackendBenchResult & { firstWordSeconds: number | null }> {
  const failed = { backend, tokensPerSecond: null, firstWordSeconds: null };
  const { baseParams } = buildModelParams(
    modelPath,
    { inferenceBackend: backend, nThreads: await hardwareService.getRecommendedThreadCount(), contextLength: TENSOR_TWIN_CONTEXT },
    { fileType },
  );
  const deadline = Date.now() + remainingMs;
  const left = () => Math.max(1, deadline - Date.now());
  const layers = backend === 'cpu' ? 0 : 99;
  const contextPromise = initLlama({
    ...baseParams,
    n_ctx: TENSOR_TWIN_CONTEXT,
    n_gpu_layers: layers,
    ...await hardwareService.loadDevices(layers),
    ...(backend === 'htp' ? { devices: ['HTP0'] } : {}),
  } as Parameters<typeof initLlama>[0]);
  let context: LlamaContext | null = null;
  const ask = (content: string, nPredict: number) =>
    withDeadline(context!.completion({ messages: [{ role: 'user', content }], n_predict: nPredict, temperature: 0 }), left(), signal);
  try {
    context = await withDeadline(contextPromise, remainingMs, signal);
    // A load that fell back to the CPU did not run where we asked.
    if (backend !== 'cpu' && !context.gpu) return failed;
    const written = await ask(SPEED_PROMPT, SPEED_REPLY_TOKENS);
    await context.clearCache(false);
    const read = await ask(READ_PROMPT, 8);
    await context.clearCache(false);
    // The shared question is a page to continue, not a chat turn: sent raw, as every Fastest bench sends it.
    const reply = await withDeadline(context.completion({ prompt: BENCH_QUESTION.prompt, n_predict: BENCH_QUESTION.tokens, temperature: 0 }), left(), signal);
    const timing = read.timings as { prompt_ms?: number; predicted_per_token_ms?: number } | undefined;
    const firstWordSeconds = timing?.prompt_ms != null ? (timing.prompt_ms + (timing.predicted_per_token_ms ?? 0)) / 1000 : null;
    const perSecond = (written.timings as { predicted_per_second?: number } | undefined)?.predicted_per_second;
    return { backend, tokensPerSecond: perSecond && perSecond > 0 ? perSecond : null, firstWordSeconds, answer: reply.text };
  } catch (error) {
    logger.warn(`[SPEED] ${backend} gguf twin benchmark failed:`, error);
    if (!context) contextPromise.then(late => late.release()).catch(() => {});
    return failed;
  } finally {
    if (context) await context.release().catch(() => {});
  }
}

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
      async twin => benchGgufTwin(twin.filePath, await readModelFileType(twin.filePath), CHIP_BUDGET_MS, signal),
      signal,
    ));
  if (signal?.aborted) return { backend, applied: false, placements: [] };
  const detail = tensorVerdictLine(verdict, tensorBaseModelName(model));
  const others = await placeOtherModalities(signal);
  if (!signal?.aborted) savePlacements(others);
  // The text model runs on the NPU or nowhere (its file is NPU bytecode). Name the NPU as the fastest
  // place only when its leg ran there, answered right and beat the CPU (a Pixel 10 measured its Gemma 3
  // 1B build at 11.1 tok/s on the NPU against 38.0 on the CPU); otherwise the card shows the measured line alone.
  const npuLeg = verdict.results.find(result => result.backend === 'npu');
  const npuRan = npuLeg?.ranOn === 'npu' && npuLeg.tokensPerSecond !== null && !verdict.wrong.includes('npu');
  const npuFastest = npuRan && verdict.fastest === 'npu';
  const llm: ModalityPlacement[] = npuFastest ? [{ modality: 'llm', place: 'npu', engine: 'litert-lm', reason: detail }] : [];
  const llmSaid = npuFastest ? 'npu' : npuRan ? 'not placed, CPU faster' : 'not placed';
  logger.log(`[SPEED] fastest settings applied: llm=${llmSaid} (${detail}) ${others.map(item => [item.modality, item.place].join('=')).join(' ')}`);
  return { backend, applied: true, placements: [...llm, ...others], detail };
}

/** What the two legs of a GGUF against its LiteRT GPU twin found. */
interface LiteRtGpuVerdict {
  twin: DownloadedModel;
  /** The LiteRT GPU build ran on the GPU, answered right and wrote faster than llama.cpp's fastest chip. */
  gpuWins: boolean;
  detail: string;
}

const legLine = (label: string, leg: { tokensPerSecond: number | null; firstWordSeconds?: number | null } | undefined, wrong: boolean): string => {
  if (!leg || leg.tokensPerSecond === null) return `${label} did not run`;
  if (wrong) return `${label} ${leg.tokensPerSecond.toFixed(1)} tok/s, wrong answer`;
  const first = leg.firstWordSeconds == null ? '' : `, first word ${leg.firstWordSeconds.toFixed(1)} s`;
  return `${label} ${leg.tokensPerSecond.toFixed(1)} tok/s${first}`;
};

/**
 * On Android, a GGUF whose same base model is also downloaded as a portable LiteRT build: llama.cpp on the chip
 * it was benched fastest on against LiteRT on the GPU, timed the same way, both asked the shared question. LiteRT
 * wins only when it ran on the GPU, answered right and wrote faster. Null when there is no such twin.
 */
async function measureLiteRtGpuTwin(model: DownloadedModel, benched: MobileBackend, signal?: AbortSignal): Promise<LiteRtGpuVerdict | null> {
  if (Platform.OS !== 'android') return null;
  const keyOf = (file: DownloadedModel) => {
    const name = getCuratedLiteRTEntry(file.fileName)?.displayName;
    return name ? liteRtBaseKey(name) : '';
  };
  const twin = liteRtGpuTwin(model, useAppStore.getState().downloadedModels, keyOf);
  if (!twin) return null;
  await activeModelService.unloadTextModel(true);
  const legs = await modelResidencyManager.runExclusive('benchmark:litert-gpu', async () => {
    const gguf = await benchGgufTwin(model.filePath, await readModelFileType(model.filePath), CHIP_BUDGET_MS, signal, benched);
    const gpu = signal?.aborted ? null : await benchLiteRT(twin, 'gpu', signal);
    return { gguf, gpu };
  });
  // Each leg is held to the right answer itself: neither is the CPU reference.
  const results = [{ ...legs.gguf, backend: 'llama.cpp' }, ...(legs.gpu ? [{ ...legs.gpu, backend: 'litert-gpu' }] : [])];
  const right = (answer: string) => BENCH_QUESTION.right.test(answer) && answer.length <= BENCH_QUESTION.maxChars;
  const wrong = results.filter(r => r.answer !== undefined && !right(r.answer)).map(r => r.backend);
  const gpuRan = legs.gpu?.ranOn === 'gpu' && legs.gpu.tokensPerSecond !== null && !wrong.includes('litert-gpu');
  const ggufSpeed = wrong.includes('llama.cpp') ? null : legs.gguf.tokensPerSecond;
  const gpuWins = gpuRan && (ggufSpeed === null || legs.gpu!.tokensPerSecond! > ggufSpeed);
  const detail = [
    legLine('LiteRT GPU', legs.gpu ?? undefined, wrong.includes('litert-gpu')),
    legLine(`llama.cpp ${benched === 'cpu' ? 'CPU' : benched === 'htp' ? 'NPU' : 'GPU'}`, legs.gguf, wrong.includes('llama.cpp')),
  ].join(' · ');
  logger.log(`[SPEED] litert gpu twin ${JSON.stringify({
    model: model.fileName,
    twin: twin.fileName,
    legs: results.map(r => ({ backend: r.backend, ran_on: 'ranOn' in r ? r.ranOn : benched, tok_s: r.tokensPerSecond === null ? null : Number(r.tokensPerSecond.toFixed(1)), first_word_s: r.firstWordSeconds == null ? null : Number(r.firstWordSeconds.toFixed(2)), answer: r.answer })),
    wrong,
    gpu_wins: gpuWins,
  })}`);
  return { twin, gpuWins, detail };
}

/**
 * The backends a run measures. A chip this build closed on is left out, so the run can finish; the next
 * update tries it again. A run nobody asked for never goes back to a chip that closed the app.
 */
export async function backendsToMeasure(automatic = true): Promise<MobileBackend[]> {
  const row = MOBILE_DEVICE_ROWS[classifyMobileDevice(await readMobileDevice())];
  const closed = closedAppBackendsFor(automatic);
  return row.benchBackends.filter(id => !(id in closed));
}

function closedAppBackendsFor(automatic: boolean): Partial<Record<InferenceBackend, string>> {
  const build = appBuildLabel();
  return Object.fromEntries(Object.entries(useAppStore.getState().closedAppBackends).filter(([, on]) => automatic || on === build));
}

/**
 * Apply the fastest settings. When a model file is given and the device has more than one backend
 * to choose from, the backends are measured first. Writes every setting the table owns; the person
 * can change any of them afterwards, and a later run is again their own explicit choice.
 *
 * `automatic`: the app started this run itself (autoSpeedTest). It chooses the chip and touches nothing else,
 * and `onWanted` is called when anything else waits for a model.
 */
export async function applyFastestSettings(opts: { modelPath?: string; signal?: AbortSignal; automatic?: { onWanted: () => void } } = {}): Promise<FastestSettingsOutcome> {
  const { downloadedModels, activeModelId } = useAppStore.getState();
  const active = downloadedModels.find(model => model.id === activeModelId);
  if (active?.engine === 'litert' && liteRtNpuSocOf(active.fileName) !== null) return applyTensorNpuFastest(active, opts.signal);
  const device = await readMobileDevice();
  const row = MOBILE_DEVICE_ROWS[classifyMobileDevice(device)];
  let benched: MobileBackend | null = useAppStore.getState().speedBenchmarkBackend ?? null;
  if (opts.modelPath && active && row.benchBackends.length > 1) {
    const closedApp = closedAppBackendsFor(!!opts.automatic);
    const results = await benchmarkBackends(opts.modelPath, await backendsToMeasure(!!opts.automatic), opts.signal, opts.automatic?.onWanted);
    if (opts.signal?.aborted) return { backend: row.defaultBackend, applied: false, placements: [] };
    benched = fastestBenchedBackend(results, row.defaultBackend);
    const { measuredChips, setSpeedBenchmark } = useAppStore.getState();
    // A chip this run got no scores from, or did not get to, keeps the verdict it had.
    const checked = results.filter(result => result.agreement);
    const before = chipsMeasuredFor(measuredChips, active.id);
    const unanswered = (ids: InferenceBackend[] = []) => ids.filter(id => !checked.some(result => result.backend === id));
    const wrong = [...unanswered(before.wrong), ...(wrongBenchedBackends(results) as InferenceBackend[])];
    const right = [...unanswered(before.right), ...checked.filter(result => result.agreement?.agrees).map(result => result.backend as InferenceBackend)];
    const unmeasured = (unmeasuredBenchedBackends(results) as InferenceBackend[]).filter(id => !wrong.includes(id));
    setSpeedBenchmark({ modelId: active.id, fastest: benched as InferenceBackend, right, wrong, unmeasured, closedApp });
  }
  if (opts.automatic) {
    const backend = benched ?? row.defaultBackend;
    useAppStore.getState().updateSettings({ inferenceBackend: backend as InferenceBackend });
    logger.log(`[SPEED] automatic test chose ${backend}`);
    return { backend, applied: true, placements: [] };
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
  // The same model as a LiteRT GPU build, when it is downloaded: chat moves to it only where it answered right and wrote faster.
  const litert = opts.modelPath && active && active.engine !== 'litert' ? await measureLiteRtGpuTwin(active, plan.backend, opts.signal) : null;
  if (opts.signal?.aborted) return { backend: plan.backend, applied: false, placements: [] };
  if (litert?.gpuWins) {
    useAppStore.getState().updateSettings({ liteRTBackend: 'gpu' });
    useAppStore.getState().setActiveModelId(litert.twin.id);
  }
  const llm: ModalityPlacement = litert?.gpuWins
    ? { modality: 'llm', place: 'gpu', engine: 'litert-lm', reason: litert.detail }
    : llmPlacement(plan.backend);
  // Every other installed modality: measured (search) or decided by what its engine runs here.
  const others = await placeOtherModalities(opts.signal);
  const placements = [llm, ...others];
  if (!opts.signal?.aborted) savePlacements(placements);
  const summary = placements.map(item => [item.modality, item.place].join('=')).join(' ');
  const measured = litert ? ` (${litert.detail})` : '';
  logger.log(`[SPEED] fastest settings applied: ${summary}${measured}`);
  return { backend: plan.backend, applied: true, placements, ...(litert ? { detail: litert.detail } : {}) };
}
