import { forgetChat, hasLiteRt, liteRtNpuSocOf, load, loadedModel, OgaiError, run, unload, type ChatMessage, type ChatResult, type EngineRanOn, type LoadedModel } from '@ogai/react-native';
import { Platform } from 'react-native';
import logger from '../utils/logger';
import { hardwareService } from './hardware';
import { modelResidencyManager } from './modelResidency';
import { compactedTurns, summarizeSession, type Turn } from './liteRTCompaction';
import { parseToolCall } from './llmToolGeneration';
import { loadPhoneFacts } from './ogaiEngine';
import type { ToolCall } from './tools/types';

/**
 * Chats on LiteRT, and on MLX on an iPhone, through OGAI-E (@ogai/react-native). OGAI-E picks the chip, loads, keeps
 * the conversation, streams, stops and frees. What is left here is the app's own: when a long chat is shortened, the
 * words a person reads when something can't be done, and the figures a reply shows.
 */

const TAG = '[LiteRTService]';

type LiteRTBackend = 'cpu' | 'gpu' | 'npu';
type Sampler = { temperature?: number; topK?: number; topP?: number; repeatPenalty?: number };
/** How a reply is written with the person's settings, for the chat, its tools and the calls beside it. */
export const liteRTSampler = (settings: { liteRTTemperature?: number; liteRTTopP?: number; repeatPenalty?: number }): Sampler => ({
  temperature: settings.liteRTTemperature,
  topK: 40,
  topP: settings.liteRTTopP,
  repeatPenalty: settings.repeatPenalty,
});
type ConversationOptions = { thinking?: boolean; samplerConfig?: Sampler; tools?: any[]; history?: Turn[] };
type Media = { imageUris?: string[]; audioUris?: string[] };

/** A chat is shortened once it fills this much of the context, while there is still room to summarize it. */
const COMPACT_AT = 0.65;
/** Context a summary keeps free of transcript: the instruction and the summary it writes. */
const SUMMARY_RESERVE_TOKENS = 260;
const CHARS_PER_TOKEN = 4;

/** iOS still counts a LiteRT model's memory as used once it is gone. Nothing else is measured around its load and unload. */
const isHeldBack = (path: string): boolean => Platform.OS === 'ios' && path.toLowerCase().endsWith('.litertlm');
/** What iOS still gives this app, in MB. */
const appFreeMB = async (): Promise<number | null> => (await hardwareService.getProcessMemory())?.availableMB || null;

interface GenerateRawHandlers {
  onToken?: (token: string) => void;
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<string>;
  onReasoning?: (token: string) => void;
  /** Calls the model wrote into its answer as text. Nobody has run them, and the reply ended there. */
  onWrittenCalls?: (calls: ToolCall[]) => void;
}

interface LiteRTBenchmarkStats {
  ttft: number;
  decodeTokensPerSecond: number;
  prefillTokensPerSecond: number;
  prefillTokenCount: number;
  decodeTokenCount: number;
  maxNumTokens?: number;
  initTimeSeconds: number;
  /** The person left the app mid-reply, and iOS allows no GPU work off screen. */
  endedEarly?: boolean;
  /** The reply stopped because the context was full, not because it was finished. */
  truncated?: boolean;
}

interface LiteRTGenerationCallbacks {
  onToken: (token: string) => void;
  onReasoning: (token: string) => void;
  onComplete: (fullContent: string, fullReasoning: string, stats?: LiteRTBenchmarkStats) => void;
  onWrittenCalls?: GenerateRawHandlers['onWrittenCalls'];
  onError: (error: Error) => void;
}

/** A conversation as the next message will be sent in it. */
interface Conversation {
  id: string;
  system: string;
  sampler: Sampler;
  /** Whether the model thinks before it answers. */
  thinking?: boolean;
  tools: any[];
  history: Turn[];
}

/** A chat that was shortened: its first `turns` turns, up to the one that says `last`, are read as `lead`. */
interface Shortened {
  id: string;
  turns: number;
  last: string;
  lead: Turn[];
}

/** The conversation a side call prepares; every other one waits until the side call is over. */
export const SIDE_CONVERSATION_ID = '__standalone__';

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const chars = (turns: readonly Turn[]): number => turns.reduce((sum, turn) => sum + turn.content.length, 0);
const backendOf = ({ ran_on }: LoadedModel): LiteRTBackend => {
  if (ran_on.device === 'cpu') return 'cpu';
  return ran_on.device === 'tensor-tpu' ? 'npu' : 'gpu';
};

/** The person's choice of chip. A file made for an NPU and an MLX model each run on one chip, so there is none to make. */
function chosenChips(path: string, backend: LiteRTBackend): Pick<Parameters<typeof load>[0], 'devices'> {
  if (!/\.litertlm$/i.test(path) || liteRtNpuSocOf(path.split('/').pop() ?? path) !== null) return {};
  return { devices: backend === 'cpu' ? ['cpu'] : ['opencl', 'metal', 'cpu'] };
}

/** Why a model did not load, in words the person can act on. */
function loadError(error: unknown, path: string): Error {
  if (!(error instanceof OgaiError)) return error instanceof Error ? error : new Error(String(error));
  const last = error.tried[error.tried.length - 1];
  if (!last || error.code === 'out_of_memory') return error;
  logger.warn(TAG, `every chip refused the model: ${JSON.stringify(error.tried)}`);
  if (liteRtNpuSocOf(path.split('/').pop() ?? path) !== null) return new Error('The NPU did not start, and this model runs only there. Pick another model.');
  return new Error(last.reason);
}

class LiteRTService {
  /** The file loaded here. The model in memory is OGAI-E's to say. */
  private path: string | null = null;
  /** What the load asked for beyond text. The engine can come up without it. */
  private asked = { vision: false, audio: false };
  /** The memory the app had before the load, with what an earlier model held back (this one reuses it), and how much
   *  less iOS gave it after. */
  private measured: { beforeMB: number; tookMB: number } | null = null;
  private conversation: Conversation = { id: '', system: '', sampler: {}, tools: [], history: [] };
  private shortened: Shortened | null = null;
  private stop: AbortController | null = null;
  private lastStats: LiteRTBenchmarkStats | undefined;
  /** Where the last reply ran. */
  private answeredOn: EngineRanOn | undefined;
  /** Tokens the conversation takes, as the engine last counted them. */
  private used = 0;
  /** The chat `used` was counted for. */
  private usedBy: string | null = null;
  /** Settles when a side call is over; a turn waits on it. */
  private sideDone: Promise<void> = Promise.resolve();
  private inSide = false;

  isAvailable(): boolean { return hasLiteRt(); }

  /** OGAI-E keeps one chat model. It is this service's while the file it holds is the one loaded here. */
  private held(): LoadedModel | null {
    const model = loadedModel('chat');
    return model && model.model === this.path ? model : null;
  }

  async loadModel(modelPath: string, backend: LiteRTBackend, opts: { supportsVision?: boolean; supportsAudio?: boolean; maxNumTokens?: number } = {}): Promise<void> {
    if (!this.isAvailable()) throw new Error('LiteRT is not available on this platform');
    // Read the chip once, so the first reply can already say where it ran (llm.ts does the same).
    loadPhoneFacts().catch(error => logger.warn(`[OGAI-E] phone facts unavailable: ${String(error)}`));
    const { supportsVision: vision = false, supportsAudio: audio = false, maxNumTokens = 4096 } = opts;
    logger.log(TAG, `loadModel — path=${modelPath} backend=${backend} vision=${vision} audio=${audio} maxNumTokens=${maxNumTokens}`);
    this.forgetEverything();
    const chosen = chosenChips(modelPath, backend);
    const before = isHeldBack(modelPath) ? await modelResidencyManager.freeWithHeldBackMB() : null;
    let model: LoadedModel;
    try {
      model = await load({ type: 'chat', model: modelPath, ...chosen, load: { context: maxNumTokens, vision, audio } });
    } catch (error) {
      logger.log(TAG, `loadModel — failed: ${words(error)}`);
      throw loadError(error, modelPath);
    }
    this.path = modelPath;
    this.asked = { vision, audio };
    const after = before && await appFreeMB();
    this.measured = before && after ? { beforeMB: before, tookMB: before - after } : null;
    const { ran_on, context } = model;
    logger.log(TAG, `loadModel — loaded ${JSON.stringify({ ran_on, context, vision: model.vision, audio: model.audio })}`);
  }

  async unloadModel(): Promise<void> {
    this.stop?.abort();
    // The slot may hold a llama.cpp model by now: that one is not ours to free.
    const mine = this.held();
    const { measured } = this;
    this.forgetEverything();
    if (!mine) return;
    const loaded = measured && await appFreeMB();
    await unload('chat');
    const now = loaded && await appFreeMB();
    if (!measured || !loaded || !now) return;
    // What the model took and did not give back. Anything the app itself took since the load is still in use.
    const keptMB = measured.tookMB - Math.max(0, now - loaded);
    modelResidencyManager.noteHeldBack(now, Math.min(keptMB, measured.beforeMB - now));
  }

  private forgetEverything(): void {
    this.path = null;
    this.measured = null;
    this.asked = { vision: false, audio: false };
    this.shortened = null;
    this.used = 0;
    this.usedBy = null;
  }

  isModelLoaded(): boolean { return this.held() !== null; }
  /** What the load took from the app (MB), where that is measured: on an iPhone. */
  getTookMB(): number | undefined { return this.held() ? this.measured?.tookMB : undefined; }
  getLoadedModelPath(): string | null { return this.held() && this.path; }
  /** Whether the loaded model takes sound itself. */
  supportsAudio(): boolean { return this.held()?.audio ?? false; }
  /** `modelPath` is loaded and came up without its picture reader, as an NPU load can. */
  loadedTextOnly(modelPath: string): boolean { return this.path === modelPath && this.held()?.vision === false; }
  /** Where the last reply ran and why it moved, as OGAI-E said; before one has ended, where the model is. */
  getRanOn(): EngineRanOn | undefined { const model = this.held(); return model ? this.answeredOn ?? model.ran_on : undefined; }
  getActiveBackend(): LiteRTBackend | null { const model = this.held(); return model && backendOf(model); }
  /** A new reply starts: the last one's figures and cut-off mark are not its own. */
  clearLastBenchmarkStats(): void { this.lastStats = undefined; }
  getLastBenchmarkStats(): LiteRTBenchmarkStats | undefined { return this.lastStats; }
  getContextUsage(): { used: number; max: number } { return { used: this.used, max: this.held()?.context ?? 4096 }; }

  /** Read the chat again from the start on its next turn: its messages were edited or taken back. */
  invalidateConversation(): void {
    this.shortened = null;
    this.usedBy = null;
    if (this.held()) forgetChat().catch(() => {});
  }

  /**
   * Set the conversation the next message is sent in. OGAI-E goes on from what it has read of it when it can. A chat
   * that fills most of the context is shortened first, to a summary and its latest turns.
   */
  async prepareConversation(id: string, system: string, opts: ConversationOptions = {}): Promise<void> {
    if (id !== SIDE_CONVERSATION_ID) await this.sideDone;
    const model = this.held();
    if (!model) throw new Error('No LiteRT model loaded');
    const { samplerConfig: sampler = {}, thinking, tools = [], history: whole = [] } = opts;
    const history = this.asShortened(id, whole);
    this.conversation = { id, system, sampler, thinking, tools, history };
    const fixed = system.length + (tools.length ? JSON.stringify(tools).length : 0);
    const size = this.usedBy === id ? this.used : Math.ceil((chars(history) + fixed) / CHARS_PER_TOKEN);
    if (history.length <= 2 || size <= model.context * COMPACT_AT) return;

    const shorter = await compactedTurns({
      history, fixedChars: fixed, maxTokens: model.context, conversationId: id,
      summarize: dropped => this.summarize(dropped, model.context),
    });
    this.usedBy = null;
    // Turns kept from an earlier summary are part of the new lead, not of the chat's own turns.
    const own = Math.min(shorter.kept, history === whole ? whole.length : whole.length - (this.shortened?.turns ?? 0));
    const turns = whole.length - own;
    if (turns > 0) this.shortened = { id, turns, last: whole[turns - 1].content, lead: shorter.turns.slice(0, shorter.turns.length - own) };
    this.conversation = { id, system, sampler, thinking, tools, history: shorter.turns };
  }

  /** The chat with the part that was summarized read as its summary, as long as that part has not been edited. */
  private asShortened(id: string, history: Turn[]): Turn[] {
    const { shortened } = this;
    if (shortened?.id !== id) return history;
    if (history[shortened.turns - 1]?.content === shortened.last) return [...shortened.lead, ...history.slice(shortened.turns)];
    this.shortened = null;
    return history;
  }

  /** A summary of the turns that go, from a transcript: they are what filled the context, so they are never replayed. */
  private summarize(dropped: Turn[], context: number): Promise<string | null> {
    const transcript = dropped.map(turn => `${turn.role}: ${turn.content}`).join('\n').slice(-Math.max(0, context - SUMMARY_RESERVE_TOKENS) * CHARS_PER_TOKEN);
    return summarizeSession(async (text, signal) => (await this.ask({ id: '', system: '', sampler: {}, tools: [], history: [] }, text, { until: signal })).text, transcript);
  }

  /** The one place this engine is asked anything, and what a Stop ends. A conversation without an id runs beside the chat. */
  private async ask(conversation: Conversation, text: string, how: { media?: Media; until?: AbortSignal } & GenerateRawHandlers): Promise<ChatResult> {
    const { id, system, sampler, thinking, tools, history } = conversation;
    const { media, until, onToken, onReasoning, onToolCall } = how;
    const stop = new AbortController();
    this.stop = stop;
    until?.addEventListener('abort', () => stop.abort());
    const parts = [
      ...(media?.imageUris ?? []).filter(Boolean).map(url => ({ type: 'image_url', image_url: { url } })),
      ...(media?.audioUris ?? []).filter(Boolean).map(url => ({ type: 'input_audio', input_audio: { format: 'wav', url } })),
    ];
    const messages: ChatMessage[] = [
      ...(system ? [{ role: 'system', content: system }] : []),
      ...history,
      { role: 'user', content: parts.length ? [{ type: 'text', text }, ...parts] : text },
    ];
    const { temperature, topK, topP, repeatPenalty } = sampler;
    const asked = run(
      {
        type: 'chat',
        model: this.path ?? '',
        input: { messages, ...(tools.length ? { tools } : {}) },
        params: { ...(thinking ? { thinking } : {}), ...(temperature !== undefined ? { temperature } : {}), ...(topK !== undefined ? { top_k: topK } : {}), ...(topP !== undefined ? { top_p: topP } : {}), ...(repeatPenalty !== undefined ? { repeat_penalty: repeatPenalty } : {}) },
        ...(id ? { session: id } : {}),
      },
      {
        signal: stop.signal, onToken, onReasoning,
        // Every tool the model is shown can be answered: without a handler it is told to go on in words.
        onToolCall: ({ function: call }) => onToolCall
          ? onToolCall(call.name, JSON.parse(call.arguments) as Record<string, unknown>)
          : Promise.resolve('Tool unavailable during this operation. Please respond directly without using tools.'),
      },
    );
    try { return await asked; } finally { if (this.stop === stop) this.stop = null; }
  }

  /** The engine came up without its picture or sound reader: say so instead of dropping what was attached. */
  private refusal(model: LoadedModel, media: Media | undefined): string | null {
    if (media?.imageUris?.some(Boolean) && !model.vision)
      return `This model can't read pictures${this.asked.vision ? " on this phone's chip" : ''}. Remove the picture to send.`;
    if (media?.audioUris?.some(Boolean) && !model.audio)
      return `This model can't hear audio${this.asked.audio ? " on this phone's chip" : ''}. Remove the recording to send.`;
    return null;
  }

  /** Send a message in the prepared conversation. Ends with exactly one onComplete or onError, a Stop included. */
  async sendMessage(text: string, callbacks: LiteRTGenerationCallbacks, media?: Media, onToolCall?: GenerateRawHandlers['onToolCall']): Promise<void> {
    const model = this.held();
    const refused = model ? this.refusal(model, media) : 'No LiteRT model loaded';
    if (refused) { callbacks.onError(new Error(refused)); return; }
    const { conversation, inSide } = this;
    if (!inSide) this.answeredOn = undefined;
    let result: ChatResult;
    try {
      result = await this.ask(inSide ? { ...conversation, id: '' } : conversation, text, {
        media, onToolCall, onToken: callbacks.onToken, onReasoning: callbacks.onReasoning,
      });
    } catch (error) {
      logger.log(TAG, `sendMessage — error: ${words(error)}`);
      if (!inSide) this.usedBy = null;
      callbacks.onError(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const { finish_reason: end, usage, timings, ran_on } = result;
    // Shape only: the reply, its thinking and tool arguments never go in the log.
    logger.log(TAG, `sendMessage — complete ${JSON.stringify({ end, usage, timings, ran_on, text: result.text.length, reasoning: result.reasoning?.length ?? 0 })}`);
    if (!inSide) {
      this.answeredOn = ran_on;
      this.used = usage.context_tokens ?? this.used;
      this.usedBy = conversation.id;
      // A caller may send again without preparing: the conversation goes on from here.
      conversation.history = [...conversation.history, { role: 'user', content: text }, { role: 'assistant', content: result.text }];
    }
    if (result.tool_calls?.length) callbacks.onWrittenCalls?.(result.tool_calls.map(parseToolCall));
    callbacks.onComplete(result.text, result.reasoning ?? '', end === 'stopped' ? undefined : {
      ttft: (timings.first_token_ms ?? 0) / 1000,
      decodeTokensPerSecond: timings.tokens_per_second ?? 0,
      prefillTokensPerSecond: timings.prompt_tokens_per_second ?? 0,
      prefillTokenCount: usage.prompt_tokens || usage.completion_tokens,
      decodeTokenCount: usage.completion_tokens,
      maxNumTokens: model?.context,
      initTimeSeconds: 0,
      ...(end === 'ended_early' ? { endedEarly: true } : {}),
      ...(end === 'context_full' ? { truncated: true } : {}),
    });
  }

  /** sendMessage as a promise of the answer. */
  generateRaw(text: string, media?: Media, handlers: GenerateRawHandlers = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      this.sendMessage(text, {
        onToken: token => handlers.onToken?.(token),
        onReasoning: token => handlers.onReasoning?.(token),
        onWrittenCalls: handlers.onWrittenCalls,
        onComplete: (content, _reasoning, stats) => { this.lastStats = stats; resolve(content); },
        onError: reject,
      }, media, handlers.onToolCall).catch(reject);
    });
  }

  /** Choose the tools a message needs: a short answer beside the chat, always the same for the same words. */
  async generateToolSelection(system: string, text: string): Promise<string> {
    if (!this.held()) throw new Error('No LiteRT model loaded');
    return (await this.ask({ id: '', system, sampler: { temperature: 0, topK: 1, topP: 1 }, tools: [], history: [] }, text, {})).text;
  }

  /** End the reply being written with the words it has. */
  stopGeneration(): Promise<void> {
    this.stop?.abort();
    return Promise.resolve();
  }

  /** Run a side call (the next-message suggestion) beside the chat, which OGAI-E keeps where the chip can. */
  async runSide<T>(job: () => Promise<T>): Promise<T> {
    const previous = this.sideDone;
    let release: () => void = () => {};
    this.sideDone = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const chat = this.conversation;
    this.inSide = true;
    try {
      return await job();
    } finally {
      this.inSide = false;
      this.conversation = chat;
      release();
    }
  }
}

export const liteRTService = new LiteRTService();
