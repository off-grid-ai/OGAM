import { contextCompactionService } from './contextCompaction';
import { useChatStore } from '../stores/chatStore';

export type Turn = { role: 'user' | 'assistant'; content: string };

const SUMMARY_INSTRUCTION =
  'Briefly summarize our conversation so far — key topics, decisions, and context. 3 to 5 sentences maximum. Do not call any tools, just answer in plain text.';

/** Closes a transcript sent with the instruction, so the last thing the model reads is the task, not a
 *  question from the dropped turns, which it would otherwise answer. */
const TRANSCRIPT_CLOSING =
  'Summarize the conversation between the markers above. Do not answer any question in it.';

const SUMMARY_LIMIT_MS = 20_000;
/** Shorter than this says nothing: a model that wrote one word did not summarize. */
const SHORTEST_SUMMARY_CHARS = 30;

/** A summary of a transcript, or null when the model wrote none in time. `ask` stops when its signal says so. */
export async function summarizeSession(ask: (text: string, signal: AbortSignal) => Promise<string>, transcript: string): Promise<string | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SUMMARY_LIMIT_MS);
  try {
    const summary = (await ask(`${SUMMARY_INSTRUCTION}\n\n<conversation>\n${transcript}\n</conversation>\n\n${TRANSCRIPT_CLOSING}`, stop.signal)).trim();
    return !stop.signal.aborted && summary.length >= SHORTEST_SUMMARY_CHARS ? summary : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const POST_COMPACT_TARGET = 0.45;
const SUMMARY_RESERVE_TOKENS = 200;
const SMALLEST_HISTORY_TOKENS = 50;
const CHARS_PER_TOKEN = 4;

/** A chat made to fit: its latest turns, after a summary of the ones that go. `kept` of its turns are as they were. */
export async function compactedTurns(params: {
  history: Turn[];
  /** Characters of instructions and tools, which stay. */
  fixedChars: number;
  maxTokens: number;
  conversationId: string;
  /** Summarizes the turns that go; null when it could not. */
  summarize: (dropped: Turn[]) => Promise<string | null>;
}): Promise<{ turns: Turn[]; kept: number }> {
  const { history, fixedChars, maxTokens, conversationId, summarize } = params;
  contextCompactionService.signalCompacting(true);
  try {
    const room = Math.max(Math.floor(maxTokens * POST_COMPACT_TARGET) - Math.ceil(fixedChars / CHARS_PER_TOKEN) - SUMMARY_RESERVE_TOKENS, SMALLEST_HISTORY_TOKENS) * CHARS_PER_TOKEN;
    let start = history.length;
    let taken = 0;
    while (start > 0 && taken + history[start - 1].content.length <= room) {
      start -= 1;
      taken += history[start].content.length;
    }
    start = Math.min(start, Math.max(0, history.length - 2));
    const recent = history.slice(start);
    const dropped = history.slice(0, start);
    const summary = dropped.length > 0 ? await summarize(dropped) : null;
    const turns: Turn[] = summary
      ? [{ role: 'user', content: `[Context from earlier in our conversation]: ${summary}` }, { role: 'assistant', content: 'Understood.' }, ...recent]
      : recent;
    const size = (list: Turn[]): number => list.reduce((sum, turn) => sum + turn.content.length, 0);
    if (dropped.length > 0 && size(turns) < size(history)) {
      useChatStore.getState().addMessage(conversationId, {
        role: 'assistant',
        content: 'Earlier messages were summarized to make room for new ones.',
        isSystemInfo: true,
      });
    }
    return { turns, kept: recent.length };
  } finally {
    contextCompactionService.signalCompacting(false);
  }
}
