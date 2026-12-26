import { BENCH_QUESTION, fastestBenchedBackend, liteRtBaseKey, liteRtCpuTwin, wrongBenchedBackends, type BackendBenchResult } from '@offgrid/models';
import logger from '../utils/logger';
import type { DownloadedModel } from '../types';
import { getCuratedLiteRTEntry } from './curatedLiteRTRegistry';
import { liteRTService } from './litert';

/**
 * "Fastest settings" for a model compiled for a Google Tensor NPU. Such a file runs on the NPU only,
 * so the CPU leg runs the same base model from another file the person has downloaded (a GGUF on
 * llama.cpp, or a portable LiteRT build). Both legs answer the shared BENCH_QUESTION, so a fast
 * NPU that answers wrong never wins (@offgrid/models fastestBenchedBackend).
 */

export type TensorBenchBackend = 'npu' | 'cpu';
export type TensorBenchResult = BackendBenchResult<TensorBenchBackend> & {
  /** Where the engine says it ran: LiteRT's own backend word, or 'cpu' for llama.cpp. */
  ranOn: string | null;
  /** The file this leg ran. */
  fileName: string;
};

/** A reply long enough to time the generation: about 80 tokens on any model. */
const SPEED_PROMPT = 'Count from 1 to 40, with the numbers separated by commas.';
/** Greedy, so both legs answer the same way. The NPU executor is greedy whatever it is given. */
const GREEDY = { temperature: 0, topK: 1, topP: 1 };

/**
 * The same base model in a file the CPU can run, among the person's downloads: a GGUF first
 * (llama.cpp is the app's CPU engine), else a portable LiteRT build. Null when they have neither;
 * it is never downloaded for them (@offgrid/models liteRtCpuTwin).
 */
export function cpuTwinOf(model: DownloadedModel, downloaded: readonly DownloadedModel[]): DownloadedModel | null {
  const name = getCuratedLiteRTEntry(model.fileName)?.displayName;
  return name ? liteRtCpuTwin(liteRtBaseKey(name), model, downloaded) : null;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('benchmark cancelled');
}

/** Decode speed from LiteRT's own stats, or from the tokens counted while it streamed. */
async function timedReply(prompt: string): Promise<{ text: string; tokensPerSecond: number | null }> {
  let tokens = 0;
  let firstAt = 0;
  const text = await liteRTService.generateRaw(prompt, undefined, {
    onToken: () => {
      tokens += 1;
      if (tokens === 1) firstAt = Date.now();
    },
  });
  const stats = liteRTService.getLastBenchmarkStats();
  if (stats && stats.decodeTokensPerSecond > 0) return { text, tokensPerSecond: stats.decodeTokensPerSecond };
  const seconds = (Date.now() - firstAt) / 1000;
  return { text, tokensPerSecond: tokens > 1 && seconds > 0 ? (tokens - 1) / seconds : null };
}

/** Load a LiteRT file on one backend, time a reply, ask the question, unload. No speed on any failure. */
async function benchLiteRT(model: DownloadedModel, backend: TensorBenchBackend, signal?: AbortSignal): Promise<TensorBenchResult> {
  const failed: TensorBenchResult = { backend, tokensPerSecond: null, ranOn: null, fileName: model.fileName };
  try {
    await liteRTService.loadModel(model.filePath, backend, { maxNumTokens: backend === 'npu' ? 4096 : 2048 });
    const ranOn = liteRTService.getActiveBackend();
    // A load that came up somewhere else did not run where we asked.
    if (ranOn !== backend) {
      logger.warn(`[SPEED] litert ${backend} came up on ${ranOn ?? 'nothing'}`);
      return { ...failed, ranOn };
    }
    throwIfAborted(signal);
    await liteRTService.prepareConversation('__bench_speed__', '', { samplerConfig: GREEDY, tools: [], history: [] });
    const speed = await timedReply(SPEED_PROMPT);
    throwIfAborted(signal);
    await liteRTService.prepareConversation('__bench_fact__', '', { samplerConfig: GREEDY, tools: [], history: [] });
    const answer = await liteRTService.generateRaw(BENCH_QUESTION.prompt);
    return { backend, tokensPerSecond: speed.tokensPerSecond, answer, ranOn, fileName: model.fileName };
  } catch (error) {
    logger.warn(`[SPEED] litert ${backend} benchmark failed:`, error);
    return failed;
  } finally {
    liteRTService.invalidateConversation();
    await liteRTService.unloadModel().catch(() => {});
  }
}

export interface TensorNpuVerdict {
  results: TensorBenchResult[];
  /** The fastest chip that ran and answered as the CPU does; 'cpu' when the NPU did not. */
  fastest: TensorBenchBackend;
  /** Chips that answered wrong where the CPU answered right. */
  wrong: TensorBenchBackend[];
  /** The file the CPU leg ran, or null when no CPU file of this model is downloaded. */
  cpuTwin: DownloadedModel | null;
}

/**
 * Measure a Tensor build on the NPU and its CPU twin on the CPU. `benchGgufCpu` is the llama.cpp
 * benchmark Fastest settings already runs for GGUF models. The caller unloads the text model and
 * holds the residency lock.
 */
export async function measureTensorNpu(
  model: DownloadedModel,
  downloaded: readonly DownloadedModel[],
  benchGgufCpu: (twin: DownloadedModel) => Promise<BackendBenchResult>,
  signal?: AbortSignal,
): Promise<TensorNpuVerdict> {
  const twin = cpuTwinOf(model, downloaded);
  const results: TensorBenchResult[] = [];
  // The CPU first: its answer is the reference the NPU's answer is checked against.
  if (twin && !signal?.aborted) {
    if (twin.engine === 'litert') results.push(await benchLiteRT(twin, 'cpu', signal));
    else {
      const cpu = await benchGgufCpu(twin);
      results.push({ backend: 'cpu', tokensPerSecond: cpu.tokensPerSecond, answer: cpu.answer, ranOn: cpu.tokensPerSecond === null ? null : 'cpu', fileName: twin.fileName });
    }
  }
  if (!signal?.aborted) results.push(await benchLiteRT(model, 'npu', signal));
  const verdict: TensorNpuVerdict = {
    results,
    fastest: fastestBenchedBackend(results, 'cpu'),
    wrong: wrongBenchedBackends(results),
    cpuTwin: twin,
  };
  logger.log(`[TPU] ${JSON.stringify({
    model: model.fileName,
    legs: results.map(r => ({ backend: r.backend, ran_on: r.ranOn, file: r.fileName, tok_s: r.tokensPerSecond === null ? null : Number(r.tokensPerSecond.toFixed(1)), answer: r.answer })),
    fastest: verdict.fastest,
    wrong: verdict.wrong,
    cpu_twin: twin?.fileName ?? null,
  })}`);
  return verdict;
}

const speed = (result: TensorBenchResult | undefined): string =>
  result?.tokensPerSecond == null ? 'did not run' : `${result.tokensPerSecond.toFixed(1)} tok/s`;

/** One line for the settings card: each chip's speed, and why the NPU lost when it did. */
export function tensorVerdictLine(verdict: TensorNpuVerdict): string {
  const npu = verdict.results.find(r => r.backend === 'npu');
  const cpu = verdict.results.find(r => r.backend === 'cpu');
  const parts = [`NPU ${speed(npu)}`];
  if (verdict.wrong.includes('npu')) parts[0] = `NPU ${speed(npu)}, wrong answer`;
  parts.push(cpu ? `CPU ${speed(cpu)}` : 'CPU not measured: download this model as GGUF to compare');
  return parts.join(' · ');
}
