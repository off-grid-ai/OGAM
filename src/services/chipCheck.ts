import type { LlamaContext } from 'llama.rn';
import { AGREEMENT_READS, AGREEMENT_STEPS, AGREEMENT_TEXT, AGREEMENT_TOP_WORDS, type TokenScore } from '@offgrid/models';

export interface FixedTextScores {
  /** How likely each next word was, at each step. */
  steps: TokenScore[][];
  /** What was read before each step, for the same reading elsewhere (chipProbe). */
  prompts: string[];
  /** How fast the first fresh read went. */
  readTokensPerSecond: number | null;
}

/**
 * Has the loaded model read the fixed text and gives the scores it computed for the next word: fresh at each
 * length, then carrying on from the last read. The same calls on two chips can be compared number by number
 * (compareWithCpu). The scores are taken before any sampling, so no setting changes them.
 */
export async function readFixedText(context: LlamaContext, signal?: AbortSignal): Promise<FixedTextScores> {
  const { tokens } = await context.tokenize(AGREEMENT_TEXT);
  const last = AGREEMENT_READS[AGREEMENT_READS.length - 1];
  if (tokens.length < last + AGREEMENT_STEPS) throw new Error(`the fixed text is only ${tokens.length} tokens in this model`);
  const steps: TokenScore[][] = [];
  const prompts: string[] = [];
  let readTokensPerSecond: number | null = null;
  const read = async (length: number) => {
    if (signal?.aborted) throw new Error('chip check cancelled');
    const prompt = await context.detokenize(tokens.slice(0, length));
    prompts.push(prompt);
    const result = await context.completion({
      prompt,
      n_predict: 1,
      temperature: 0,
      ignore_eos: true,
      n_probs: AGREEMENT_TOP_WORDS,
      post_sampling_probs: false,
    });
    readTokensPerSecond ??= result.timings?.prompt_per_second ?? null;
    steps.push((result.completion_probabilities?.[0]?.probs ?? []).map(({ tok_id, prob }) => ({ id: tok_id, prob })));
  };
  for (const length of AGREEMENT_READS) {
    await context.clearCache();
    await read(length);
  }
  // No clearing from here: each step adds one word to what the chip already holds, as a chat's next turn does.
  for (let step = 1; step <= AGREEMENT_STEPS; step += 1) await read(last + step);
  return { steps, prompts, readTokensPerSecond };
}
