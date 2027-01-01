import { liteRtBaseKey, liteRtCpuTwin } from './liteRtTwins';
import { BENCH_QUESTION, fastestBenchedBackend, wrongBenchedBackends, type BackendBenchResult } from '@ogai/react-native';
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

type TensorBenchBackend = 'npu' | 'gpu' | 'cpu';
export type TensorBenchResult = BackendBenchResult<TensorBenchBackend> & {
  /** Where the engine says it ran: LiteRT's own backend word, or 'cpu' for llama.cpp. */
  ranOn: string | null;
  /** The file this leg ran. */
  fileName: string;
  /** Seconds from sending READ_PROMPT (about 1,000 tokens, the size of a chat's tools and instructions) to the first word. */
  firstWordSeconds?: number | null;
};

/** A reply long enough to time the writing: about 300 tokens on any model. Both legs send it. */
export const SPEED_PROMPT = 'Count from 1 to 100, with the numbers separated by commas.';
/** Tokens the CPU leg may write for SPEED_PROMPT; the NPU leg writes until it stops, about the same. */
export const SPEED_REPLY_TOKENS = 320;
/** About how many tokens READ_PROMPT is. */
const READ_TOKENS = 1000;
const readSpeed = (firstWordSeconds: number | null | undefined): number | null => (firstWordSeconds ? READ_TOKENS / firstWordSeconds : null);
const READ_LINE = 'The lighthouse keeper wrote the date, the wind and the colour of the sea in the log every evening. ';
/**
 * About 1,000 tokens to read before a one-word answer: what a chat sends ahead of the first message
 * (tools and instructions), where most of the wait before the first word is. Both legs send it.
 */
export const READ_PROMPT = `${READ_LINE.repeat(48)}\nWhat did the keeper write in the log? Answer in three words.`;
/** Greedy, so both legs answer the same way. The NPU executor is greedy whatever it is given. */
const GREEDY = { temperature: 0, topK: 1, topP: 1 };

/**
 * The same base model in a file the CPU can run, among the person's downloads: a GGUF first
 * (llama.cpp is the app's CPU engine), else a portable LiteRT build. Null when they have neither;
 * it is never downloaded for them (liteRtCpuTwin).
 */
export function cpuTwinOf(model: DownloadedModel, downloaded: readonly DownloadedModel[]): DownloadedModel | null {
  const name = getCuratedLiteRTEntry(model.fileName)?.displayName;
  return name ? liteRtCpuTwin(liteRtBaseKey(name), model, downloaded) : null;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('benchmark cancelled');
}

/** Writing speed and first word from LiteRT's own stats, else from the clock while it streamed. */
async function timedReply(prompt: string): Promise<{ text: string; tokensPerSecond: number | null; firstWordSeconds: number | null }> {
  let tokens = 0;
  let firstAt = 0;
  const sentAt = Date.now();
  const text = await liteRTService.generateRaw(prompt, undefined, {
    onToken: () => {
      tokens += 1;
      if (tokens === 1) firstAt = Date.now();
    },
  });
  const stats = liteRTService.getLastBenchmarkStats();
  const seconds = (Date.now() - firstAt) / 1000;
  const clockSpeed = tokens > 1 && seconds > 0 ? (tokens - 1) / seconds : null;
  const clockFirst = tokens > 0 ? (firstAt - sentAt) / 1000 : null;
  return {
    text,
    tokensPerSecond: stats && stats.decodeTokensPerSecond > 0 ? stats.decodeTokensPerSecond : clockSpeed,
    firstWordSeconds: stats && stats.ttft > 0 ? stats.ttft : clockFirst,
  };
}

/** Load a LiteRT file on one backend, time a reply, ask the question, unload. No speed on any failure. */
export async function benchLiteRT(model: DownloadedModel, backend: TensorBenchBackend, signal?: AbortSignal): Promise<TensorBenchResult> {
  const failed: TensorBenchResult = { backend, tokensPerSecond: null, ranOn: null, fileName: model.fileName };
  // Cancel ends the reply being written, not only the ones after it.
  const stop = () => { liteRTService.stopGeneration(); };
  signal?.addEventListener('abort', stop);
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
    await liteRTService.prepareConversation('__bench_read__', '', { samplerConfig: GREEDY, tools: [], history: [] });
    const read = await timedReply(READ_PROMPT);
    throwIfAborted(signal);
    await liteRTService.prepareConversation('__bench_fact__', '', { samplerConfig: GREEDY, tools: [], history: [] });
    const said = await liteRTService.generateRaw(BENCH_QUESTION.prompt);
    // A chip that says nothing after a long read would leave a chat without a reply, whatever it says here.
    const readNothing = read.text.trim() === '';
    if (readNothing) logger.warn(`[SPEED] litert ${backend} returned nothing for the long prompt; it said ${JSON.stringify(said.slice(0, 80))} to the question`);
    const answer = readNothing ? '' : said;
    return { backend, tokensPerSecond: speed.tokensPerSecond, firstWordSeconds: read.firstWordSeconds, answer, ranOn, fileName: model.fileName };
  } catch (error) {
    logger.warn(`[SPEED] litert ${backend} benchmark failed:`, error);
    return failed;
  } finally {
    signal?.removeEventListener('abort', stop);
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
 * Measure a Tensor build on the NPU and its CPU twin on the CPU, the same way on both: the engine's
 * own timing of SPEED_PROMPT's reply (writing speed) and of READ_PROMPT (first word), then the shared
 * question. `benchGgufCpu` runs those on llama.cpp for a GGUF twin. The caller unloads the text model
 * and holds the residency lock.
 */
export async function measureTensorNpu(
  model: DownloadedModel,
  downloaded: readonly DownloadedModel[],
  benchGgufCpu: (twin: DownloadedModel) => Promise<BackendBenchResult & { firstWordSeconds?: number | null }>,
  signal?: AbortSignal,
): Promise<TensorNpuVerdict> {
  const twin = cpuTwinOf(model, downloaded);
  const results: TensorBenchResult[] = [];
  // The CPU first: its answer is the reference the NPU's answer is checked against.
  if (twin && !signal?.aborted) {
    if (twin.engine === 'litert') results.push(await benchLiteRT(twin, 'cpu', signal));
    else {
      const cpu = await benchGgufCpu(twin);
      results.push({ backend: 'cpu', tokensPerSecond: cpu.tokensPerSecond, firstWordSeconds: cpu.firstWordSeconds ?? null, answer: cpu.answer, ranOn: cpu.tokensPerSecond === null ? null : 'cpu', fileName: twin.fileName });
    }
  }
  if (!signal?.aborted) results.push(await benchLiteRT(model, 'npu', signal));
  // Ranked by a whole chat turn, reading and writing: the NPU reads many times faster than the CPU and writes slower.
  const turns = results.map(result => ({ ...result, readTokensPerSecond: readSpeed(result.firstWordSeconds) }));
  const verdict: TensorNpuVerdict = {
    results,
    fastest: fastestBenchedBackend(turns, 'cpu'),
    wrong: wrongBenchedBackends(results),
    cpuTwin: twin,
  };
  logger.log(`[TPU] ${JSON.stringify({
    model: model.fileName,
    legs: results.map(r => ({ backend: r.backend, ran_on: r.ranOn, file: r.fileName, tok_s: r.tokensPerSecond === null ? null : Number(r.tokensPerSecond.toFixed(1)), first_word_s: r.firstWordSeconds == null ? null : Number(r.firstWordSeconds.toFixed(2)), answer: r.answer })),
    fastest: verdict.fastest,
    wrong: verdict.wrong,
    cpu_twin: twin?.fileName ?? null,
  })}`);
  return verdict;
}

const speed = (result: TensorBenchResult | undefined): string =>
  result?.tokensPerSecond == null ? 'did not run' : `${result.tokensPerSecond.toFixed(1)} tok/s`;
const figures = (result: TensorBenchResult): string =>
  result.firstWordSeconds == null ? speed(result) : `${speed(result)}, first word ${result.firstWordSeconds.toFixed(1)} s`;

/**
 * What the settings card says: each chip's writing speed and first word, why the NPU lost when it
 * answered wrong, and plainly that the model runs only on the NPU when the same model is faster on
 * the CPU. `modelName` is the base model ("Gemma 3 1B").
 */
export function tensorVerdictLine(verdict: TensorNpuVerdict, modelName = 'this model'): string {
  const npu = verdict.results.find(r => r.backend === 'npu');
  const cpu = verdict.results.find(r => r.backend === 'cpu');
  const npuRight = npu?.tokensPerSecond != null && !verdict.wrong.includes('npu');
  if (npu && cpu?.tokensPerSecond != null && npuRight && verdict.fastest === 'cpu') {
    return `This model runs only on the NPU (${figures(npu)}). On the CPU, ${modelName} finishes its answer sooner (${figures(cpu)}).`;
  }
  const parts = [npu?.tokensPerSecond != null ? `NPU ${figures(npu)}` : 'NPU did not run'];
  if (verdict.wrong.includes('npu')) parts[0] = `NPU ${speed(npu)}, wrong answer`;
  parts.push(cpu ? (cpu.tokensPerSecond != null ? `CPU ${figures(cpu)}` : 'CPU did not run') : 'CPU not measured: download this model as GGUF to compare');
  return parts.join(' · ');
}

/** "Gemma 3 1B" for "Gemma 3 1B (Tensor NPU)". */
export function tensorBaseModelName(model: DownloadedModel): string {
  const name = getCuratedLiteRTEntry(model.fileName)?.displayName;
  return name?.split(' (')[0] ?? 'this model';
}
