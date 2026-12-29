import { NativeModules, Platform } from 'react-native';
import { AGREEMENT_READS, AGREEMENT_TOP_WORDS, type TokenScore } from '@offgrid/models';

/**
 * Tries a chip in a process of its own (Android, ChipProbeService). A graphics driver can kill the process it runs
 * in and nothing in the app can catch that; there it ends the try, and the app stays open.
 */
export interface ChipTry {
  /** What a chat loads the model with on this chip (engineLoadParams), handed over whole. */
  params: Record<string, unknown>;
  /** The same texts the CPU read (readFixedText). */
  prompts: readonly string[];
}

export type ChipTryResult =
  | { crashed: true }
  | { error: string }
  | { tokensPerSecond: number; readTokensPerSecond: number; chip: string; steps: TokenScore[][] };

interface ChipProbeNative {
  run(options: object): Promise<string>;
  stop(): void;
}

const native = (): ChipProbeNative | undefined =>
  Platform.OS === 'android' ? (NativeModules.ChipProbeModule as ChipProbeNative | undefined) : undefined;

/** Whether chips can be tried without risking the app. */
export const canTryChipsApart = (): boolean => !!native();

/** Resolves when the chip answered, failed, crashed, or was stopped by the signal or the time limit. Never rejects. */
export async function tryChipApart(ask: ChipTry, limitMs: number, signal?: AbortSignal): Promise<ChipTryResult> {
  const probe = native();
  if (!probe || signal?.aborted) return { error: 'not started' };
  const stop = () => probe.stop();
  const timer = setTimeout(stop, limitMs);
  signal?.addEventListener('abort', stop);
  try {
    const said = JSON.parse(await probe.run({
      params: JSON.stringify(ask.params), prompts: ask.prompts, freshReads: AGREEMENT_READS.length, top: AGREEMENT_TOP_WORDS,
    }));
    if (said.crashed) return { crashed: true };
    if (!Array.isArray(said.steps)) return { error: String(said.error ?? 'no answer') };
    return { ...said, steps: said.steps.map((step: [number, number][]) => step.map(([id, prob]) => ({ id, prob }))) };
  } catch (error) {
    return { error: String(error) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
