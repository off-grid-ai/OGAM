/**
 * liteRTCompaction — summarizing a LiteRT chat and making it shorter when it fills the context.
 *
 * Both functions take what asks the model as an argument (the LiteRT service passes its own); the tests pass plain
 * functions that answer as a model does. Everything else is real: the compacting state the chat shows, the stores.
 */
import { compactedTurns, summarizeSession, type Turn } from '../../../src/services/liteRTCompaction';
import { contextCompactionService } from '../../../src/services/contextCompaction';

const SUMMARY = 'We discussed the project plan, milestones, and the next steps.';

describe('summarizeSession', () => {
  afterEach(() => jest.useRealTimers());

  it('gives the summary, trimmed', async () => {
    await expect(summarizeSession(async () => `  ${SUMMARY}\n`, 'user: hi')).resolves.toBe(SUMMARY);
  });

  it('sends the transcript between the instruction and the task', async () => {
    let asked = '';
    await summarizeSession(async text => { asked = text; return SUMMARY; }, 'user: Write a story about Paris');
    expect(asked).toMatch(
      /^Briefly summarize[\s\S]*<conversation>\nuser: Write a story about Paris\n<\/conversation>\n\nSummarize the conversation between the markers above\. Do not answer any question in it\.$/,
    );
  });

  it.each(['', '   ', 'hello world'])('gives none when the model wrote only %j', async said => {
    await expect(summarizeSession(async () => said, 'user: hi')).resolves.toBeNull();
  });

  it('gives none when the model fails', async () => {
    await expect(summarizeSession(async () => { throw new Error('generation failed'); }, 'user: hi')).resolves.toBeNull();
  });

  it('stops a summary that takes too long, and gives none', async () => {
    jest.useFakeTimers();
    const summary = summarizeSession((_text, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(SUMMARY));
    }), 'user: hi');
    jest.advanceTimersByTime(20_001);
    await expect(summary).resolves.toBeNull();
  });
});

describe('compactedTurns', () => {
  const summarize = async (): Promise<string | null> => 'A summary.';
  const base = { fixedChars: 16, maxTokens: 1000, conversationId: 'conv-1', summarize };
  /** Six turns too long to keep together: the older ones go. */
  const long: Turn[] = Array.from({ length: 6 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `turn ${i} ${'x'.repeat(600)}`,
  }));

  it('shows the compacting state while it runs, then clears it, a failure included', async () => {
    const states: boolean[] = [];
    const unsubscribe = contextCompactionService.subscribeCompacting((on: boolean) => states.push(on));
    await compactedTurns({ ...base, history: [] });
    expect(states.slice(-2)).toEqual([true, false]);
    await expect(compactedTurns({ ...base, history: long, summarize: () => Promise.reject(new Error('no')) })).rejects.toThrow('no');
    unsubscribe();
    expect(states.slice(-2)).toEqual([true, false]);
  });

  it('summarizes only the turns that go, and starts the chat with that summary', async () => {
    let dropped: Turn[] = [];
    const { turns, kept } = await compactedTurns({ ...base, history: long, summarize: async going => { dropped = going; return 'A summary.'; } });
    expect(turns[0].content).toContain('A summary.');
    expect(turns[1].content).toBe('Understood.');
    expect(dropped).toEqual(long.slice(0, long.length - kept));
    expect(turns.slice(2)).toEqual(long.slice(-kept));
  });

  it('leaves a chat that fits as it is, and asks for no summary', async () => {
    const history: Turn[] = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }];
    await expect(compactedTurns({ ...base, history, summarize: () => Promise.reject(new Error('asked')) })).resolves.toEqual({ turns: history, kept: 2 });
  });

  it('keeps the latest turns alone when there is no summary', async () => {
    const { turns, kept } = await compactedTurns({ ...base, history: long, summarize: async () => null });
    expect(turns).toEqual(long.slice(-kept));
    expect(kept).toBeLessThan(long.length);
  });

  it('keeps the last question and answer even when the context is tiny', async () => {
    const { kept } = await compactedTurns({ ...base, maxTokens: 100, history: long, summarize: async () => null });
    expect(kept).toBe(2);
  });
});
