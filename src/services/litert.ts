/**
 * LiteRTService — JS bridge to the native LiteRTModule (LiteRTModule.kt on Android, LiteRTChat.swift on iPhone).
 *
 * Architecture notes:
 * - The native Conversation object holds turn history internally.
 *   JS sends only the current user message via sendMessage().
 * - Call resetConversation() before each generation (MVP approach).
 *   This is safe and correct for all flows including retry/edit/switch.
 * - onComplete receives fully accumulated content, not an empty string.
 */

import { NativeModules, NativeEventEmitter, EmitterSubscription } from 'react-native';
import logger from '../utils/logger';
import { writingSpeed } from '../utils/writingSpeed';
import { alternatingTurns, liteRtBackendFor, liteRtNpuDriverSentence, liteRtNpuSocOf, squashSoc } from '@offgrid/models';
import { summarizeSession, runCompaction } from './liteRTCompaction';
import { hardwareService } from './hardware';
import { loadPhoneFacts } from './ogaiEngine';

const TAG = '[LiteRTService]';

const { LiteRTModule } = NativeModules;

// Events emitted by the native module
const EVENT_TOKEN     = 'litert_token';
const EVENT_THINKING  = 'litert_thinking';
const EVENT_COMPLETE  = 'litert_complete';
const EVENT_ERROR     = 'litert_error';
const EVENT_TOOL_CALL = 'litert_tool_call';

/** Context a summary session keeps free of transcript: the instruction and the summary it writes. */
const SUMMARY_SESSION_RESERVE_TOKENS = 260;

/** The smallest context native gives a load it can afford (LiteRTModule's MIN_TOKEN_FLOOR). */
const MIN_USABLE_CONTEXT_TOKENS = 1024;

/** The engine can stop a token or two short of its limit. */
const CONTEXT_FULL_SLACK_TOKENS = 2;

/** Past any normal answer to the warm-up's "Hi" (about 10 pieces). */
const WARMUP_MAX_PIECES = 24;

type LiteRTBackend = 'cpu' | 'gpu' | 'npu';

/**
 * The backend a load asks native for. A file compiled for this phone's NPU (…_Google_Tensor_G5.litertlm
 * on a Pixel 10) runs there: that build exists only for that chip. The same file on any other phone,
 * or on a phone whose NPU failed its checks, is refused before native: no CPU or GPU can run it.
 * Any other NPU request loads on the GPU instead (@offgrid/models liteRtBackendFor).
 */
async function resolveLiteRTBackend(modelPath: string, requested: LiteRTBackend): Promise<LiteRTBackend> {
  const fileName = modelPath.split('/').pop() ?? modelPath;
  const phone = await hardwareService.getLiteRtPhone();
  const backend = liteRtBackendFor(fileName, phone, requested);
  if (backend === null) {
    logger.warn(`[TPU] ${JSON.stringify({ ran_on: null, refused: liteRtNpuSocOf(fileName), phone: phone.soc, npuUsable: phone.npuUsable, path: modelPath })}`);
    // An old driver is named only for a file made for this phone's own chip: an update would not help another chip's file.
    const driver = phone.soc !== null && liteRtNpuSocOf(fileName) === squashSoc(phone.soc) ? liteRtNpuDriverSentence(phone) : null;
    throw new Error(driver ? `This model runs only on the NPU. ${driver}` : "This model runs only on an NPU this phone can't use. Pick another model.");
  }
  return backend;
}

interface ReplySpeeds { ttft?: number; decodeTokensPerSecond?: number; prefillTokensPerSecond?: number }

/**
 * The speeds a LiteRT reply shows: the engine's own (getBenchmarkInfo) where it measured one, else the
 * app's wall clock. A missing or zero engine figure (a tool-call turn, an engine that did not measure)
 * never shows as 0 while the clock has a number; 0 means neither measured it, and the chat hides it.
 */
export function liteRtReplySpeeds(engine: ReplySpeeds, clock: ReplySpeeds): Required<ReplySpeeds> {
  const measured = (value: number | undefined): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
  return {
    ttft: measured(engine.ttft) ?? measured(clock.ttft) ?? 0,
    decodeTokensPerSecond: measured(engine.decodeTokensPerSecond) ?? measured(clock.decodeTokensPerSecond) ?? 0,
    prefillTokensPerSecond: measured(engine.prefillTokensPerSecond) ?? measured(clock.prefillTokensPerSecond) ?? 0,
  };
}

interface GenerateRawHandlers {
  onToken?: (token: string) => void;
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<string>;
  onReasoning?: (token: string) => void;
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

interface LiteRTMemoryInfo {
  totalRamMb: number;
  usedRamMb: number;
  availRamMb: number;
  gpuPrivateMb: number;
  lowMemory: boolean;
}

interface LiteRTGenerationCallbacks {
  onToken: (token: string) => void;
  onReasoning: (token: string) => void;
  onComplete: (fullContent: string, fullReasoning: string, stats?: LiteRTBenchmarkStats) => void;
  onError: (error: Error) => void;
}

type HistoryTurn = { role: 'user' | 'assistant'; content: string };

/**
 * Earlier turns as LiteRT replays them ahead of the next question: alternating from the user and ending
 * with the assistant, or Gemma 3's template refuses the question. A question that never got an answer
 * (Stop before the first word) says so.
 */
function replayableHistory(history: readonly HistoryTurn[] | undefined): HistoryTurn[] {
  const turns = alternatingTurns(history ?? []);
  return turns.at(-1)?.role === 'user' ? [...turns, { role: 'assistant', content: '(No answer.)' }] : turns;
}

/** The conversation a side call prepares; every other one waits until the side call is over. */
export const SIDE_CONVERSATION_ID = '__standalone__';

class LiteRTService {
  /** Ends the turn in flight when the person stops it: a Stop clears the native event listeners, so
   *  neither litert_complete nor litert_error reaches that turn's callbacks any more. Every sendMessage
   *  therefore ends with exactly one onComplete or onError, a Stop included (as llama.rn resolves a
   *  stopped completion), and a caller awaiting the turn is never left waiting. */
  private endStoppedTurn: (() => void) | null = null;
  private loaded = false;
  /** The file the engine holds, so "is this model ready" means this model, not any LiteRT model. */
  private loadedModelPath: string | null = null;
  private modelSupportsAudio = false;
  /** What the engine came up with: a TPU load can drop vision and run text-only. */
  private modelSupportsVision = false;
  /** The load asked for vision or audio and the engine came up without it (an NPU load that dropped it). */
  private visionDropped = false;
  private audioDropped = false;
  /** The backend this load asked native for, after the Tensor routing: what ran_on is checked against. */
  private requestedBackend: LiteRTBackend | null = null;
  private activeBackend: LiteRTBackend | null = null;
  private readonly emitter: NativeEventEmitter | null = null;
  private subscriptions: EmitterSubscription[] = [];

  // Accumulated content for current generation
  private currentContent = '';
  private currentReasoning = '';
  private currentToolCallHandler: ((name: string, args: Record<string, unknown>) => Promise<string>) | null = null;

  // Multi-turn tracking — reset conversation only when context changes
  private activeConversationId: string | null = null;
  private activeSystemPrompt: string | null = null;
  private activeToolsJson: string | null = null;
  // Last sampler config pushed to native. LiteRT applies the sampler only on a
  // conversation reset, so a mid-conversation temperature/top-p change (same id/sys/
  // tools) was ignored until an unrelated reset (Q18). Track it so prepareConversation
  // resets when the sampler DIFFERS — converging with llama (re-applies every completion).
  private activeSamplerJson: string | null = null;
  private _lastBenchmarkStats: LiteRTBenchmarkStats | undefined = undefined;

  // Context usage tracking — cumulative tokens across turns, reset on conversation reset
  private cumulativeTokens = 0;
  private configuredMaxTokens = 4096;
  /** Settles when a side call has handed the chat's conversation back; a turn waits on it. */
  private sideDone: Promise<void> = Promise.resolve();
  private inSide = false;
  /** Moves when the engine is loaded or unloaded: what a side call parked before that is gone. */
  private engineEpoch = 0;

  constructor() {
    if (LiteRTModule) {
      this.emitter = new NativeEventEmitter(LiteRTModule);
      logger.log(TAG, 'initialized — native module available');
    } else {
      logger.log(TAG, 'native module not available on this platform');
    }
  }

  // ---------------------------------------------------------------------------
  // loadModel
  // ---------------------------------------------------------------------------

  async loadModel(modelPath: string, preferredBackend: LiteRTBackend, opts: { supportsVision?: boolean; supportsAudio?: boolean; maxNumTokens?: number } = {}): Promise<void> {
    if (!this.isAvailable()) throw new Error('LiteRT is not available on this platform');
    // OGAI-E: read the chip once, so the first reply can already say where it ran (llm.ts does the same).
    loadPhoneFacts().catch(error => logger.warn(`[OGAI-E] phone facts unavailable: ${String(error)}`));
    const requestedBackend = preferredBackend;
    preferredBackend = await resolveLiteRTBackend(modelPath, preferredBackend);
    this.requestedBackend = preferredBackend;
    const { supportsVision = false, supportsAudio = false, maxNumTokens = 4096 } = opts;
    this.configuredMaxTokens = maxNumTokens;
    this.engineEpoch++;
    logger.log(TAG, `loadModel — path=${modelPath} backend=${preferredBackend} supportsVision=${supportsVision} supportsAudio=${supportsAudio} maxNumTokens=${maxNumTokens}`);

    try {
      // Native resolves a map { backend, maxNumTokens } — maxNumTokens is the EFFECTIVE
      // budget after the native RAM clamp (may be < requested). Adopt it so compaction
      // thresholds + the context-usage bar aren't stale. Tolerate a bare string from an
      // older native build (backward-compatible).
      const res: string | { backend: string; maxNumTokens?: number; vision?: boolean; audio?: boolean } =
        await LiteRTModule.loadModel(modelPath, preferredBackend, supportsVision, supportsAudio, maxNumTokens);
      logger.log(`[WIRE-LITERT-LOAD] ${JSON.stringify({ requested: requestedBackend, attempted: preferredBackend, supportsVision, supportsAudio, maxNumTokens, res })}`); // [WIRE]
      const actualBackend = typeof res === 'string' ? res : res.backend;
      if (typeof res === 'object' && typeof res.maxNumTokens === 'number' && res.maxNumTokens > 0) {
        if (res.maxNumTokens !== this.configuredMaxTokens) {
          logger.log(TAG, `loadModel — native clamped context ${this.configuredMaxTokens} → ${res.maxNumTokens}`);
        }
        // Native clamps below its own floor only when free RAM cannot hold even the weights; it leaves
        // refusing to the caller, and a Load Anyway has no other guard. A context that small cannot fit
        // the system prompt, so every turn would fail as "context full".
        if (res.maxNumTokens < maxNumTokens && res.maxNumTokens < MIN_USABLE_CONTEXT_TOKENS) {
          await LiteRTModule.unloadModel().catch(() => {});
          throw new Error(
            'Not enough free memory to run this model right now. Close other apps or choose a smaller model.',
          );
        }
        this.configuredMaxTokens = res.maxNumTokens;
      }
      this.activeBackend = actualBackend as LiteRTBackend;
      this.loaded = true;
      // Native reports what the engine came up with: a TPU load can drop to text-only.
      this.modelSupportsVision = typeof res === 'object' && typeof res.vision === 'boolean' ? res.vision : supportsVision;
      this.visionDropped = supportsVision && !this.modelSupportsVision;
      this.modelSupportsAudio = typeof res === 'object' && typeof res.audio === 'boolean' ? res.audio : supportsAudio;
      this.audioDropped = supportsAudio && !this.modelSupportsAudio;
      this.loadedModelPath = modelPath;
      logger.log(TAG, `loadModel — loaded on ${this.activeBackend}`);
    } catch (e) {
      this.loaded = false;
      this.loadedModelPath = null;
      this.activeBackend = null;
      this.modelSupportsAudio = false;
      this.modelSupportsVision = false;
      this.visionDropped = false;
      this.audioDropped = false;
      logger.log(TAG, `loadModel — failed: ${String(e)}`);
      // A Tensor build runs on the NPU or nowhere: no CPU or GPU tier can run its TPU bytecode, so
      // say where it failed instead of a bare "All backends failed".
      if (preferredBackend === 'npu') {
        logger.warn(`[TPU] ${JSON.stringify({ ran_on: null, failed_on: 'npu', path: modelPath, error: String(e) })}`);
        throw new Error('The NPU did not start, and this model runs only there. Pick another model.');
      }
      throw e;
    }
  }

  /** Whether the currently loaded model accepts audio input directly. */
  supportsAudio(): boolean {
    return this.loaded && this.modelSupportsAudio;
  }

  /** True when `modelPath` is the loaded model and its engine came up without vision: a TPU load
   *  whose vision executor could not start dropped to text-only, so native would discard images. */
  loadedTextOnly(modelPath: string): boolean {
    return this.loaded && this.loadedModelPath === modelPath && !this.modelSupportsVision;
  }

  // ---------------------------------------------------------------------------
  // resetConversation — cheap: closes + recreates Conversation, Engine stays
  // ---------------------------------------------------------------------------

  async resetConversation(
    systemPrompt: string,
    opts?: {
      samplerConfig?: { temperature?: number; topK?: number; topP?: number };
      tools?: any[];
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    },
  ): Promise<void> {
    if (!this.isAvailable() || !this.loaded) throw new Error('No LiteRT model loaded');
    const { samplerConfig, tools } = opts ?? {};
    const history = replayableHistory(opts?.history);
    const temperature = samplerConfig?.temperature ?? 0.8;
    const topK = samplerConfig?.topK ?? 40;
    const topP = samplerConfig?.topP ?? 0.95;
    const toolsJson = tools && tools.length > 0 ? JSON.stringify(tools) : '';
    const historyJson = history && history.length > 0 ? JSON.stringify(history) : '';
    await LiteRTModule.resetConversation(systemPrompt, temperature, topK, topP, toolsJson, historyJson);
    this.activeSystemPrompt = systemPrompt;
    this.activeToolsJson = toolsJson;
    this.activeSamplerJson = JSON.stringify({ temperature, topK, topP });
    // Seed the counter with estimated tokens already in the KV cache from history + system prompt.
    // The SDK loads these silently via ConversationConfig.initialMessages so they never appear
    // in lastPrefillTokenCount, causing cumulativeTokens to undercount and auto-compact to fire too late.
    const historyChars = (history ?? []).reduce((sum, m) => sum + m.content.length, 0);
    const systemChars = systemPrompt.length;
    const toolsChars = toolsJson.length;
    this.cumulativeTokens = Math.ceil((historyChars + systemChars + toolsChars) / 4);
  }

  /**
   * Ensure conversation is ready for the given context.
   * Resets only when conversationId or systemPrompt has changed — preserves
   * native turn history for follow-up messages in the same conversation.
   *
   * Auto-compact fires at 65% of context:
   * - Active session: asks the model to summarize what was discussed, then resets
   *   with [summary context + recent turns]. One reset only — summarization runs
   *   in the current KV cache while headroom still exists.
   * - First load (no active session): falls back to slicing the oldest half because
   *   we cannot summarize a session that has not been loaded yet.
   */
  async prepareConversation(
    conversationId: string,
    systemPrompt: string,
    opts?: {
      samplerConfig?: { temperature?: number; topK?: number; topP?: number };
      tools?: any[];
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    },
  ): Promise<void> {
    if (conversationId !== SIDE_CONVERSATION_ID) await this.sideDone;
    const toolsJson = opts?.tools && opts.tools.length > 0 ? JSON.stringify(opts.tools) : '';

    const maxTokens = this.configuredMaxTokens;
    const history = opts?.history;
    const incomingEstimate = history ? Math.ceil((history.reduce((s, m) => s + m.content.length, 0) + systemPrompt.length + toolsJson.length) / 4) : 0;

    const COMPACT_THRESHOLD = 0.65;
    const threshold = maxTokens * COMPACT_THRESHOLD;
    // For an active session cumulativeTokens tracks actual KV cache usage — use it directly.
    // For a new/switched session cumulativeTokens is stale; use incomingEstimate instead.
    const isActiveSession = this.activeConversationId === conversationId;
    const tokenMeasure = isActiveSession ? this.cumulativeTokens : incomingEstimate;
    const needsCompact = maxTokens > 0 && history != null && history.length > 2 &&
      tokenMeasure > threshold;

    if (needsCompact && history) {
      await runCompaction({
        history,
        systemPrompt,
        maxTokens,
        conversationId,
        opts: { samplerConfig: opts?.samplerConfig, tools: opts?.tools },
        summarize: (droppedTurns) => this.summarizeTurns(droppedTurns, maxTokens),
        resetFn: (p, o) => this.resetConversation(p, o),
      });
      this.activeConversationId = conversationId;
      this.activeSystemPrompt = systemPrompt;
      this.activeToolsJson = toolsJson;
      return;
    }

    const sc = opts?.samplerConfig;
    const incomingSamplerJson = JSON.stringify({
      temperature: sc?.temperature ?? 0.8,
      topK: sc?.topK ?? 40,
      topP: sc?.topP ?? 0.95,
    });
    const idChanged = this.activeConversationId !== conversationId;
    const sysChanged = this.activeSystemPrompt !== systemPrompt;
    const toolsChanged = this.activeToolsJson !== toolsJson;
    // Re-apply the sampler when it differs even if id/sys/tools are unchanged — a
    // mid-conversation temperature/top-p change must take effect on the next send (Q18).
    const samplerChanged = this.activeSamplerJson !== incomingSamplerJson;
    const needsReset = idChanged || sysChanged || toolsChanged || samplerChanged;
    if (needsReset) {
      await this.resetConversation(systemPrompt, { samplerConfig: opts?.samplerConfig, tools: opts?.tools, history: opts?.history });
      this.activeConversationId = conversationId;
    }
  }

  /**
   * Summarizes the turns compaction drops, as a transcript sent to an empty session. Those turns are
   * what overflowed the context, so they are never replayed as history; the oldest text is cut first
   * when even the transcript would not fit beside the instruction and the summary.
   */
  private async summarizeTurns(
    droppedTurns: Array<{ role: 'user' | 'assistant'; content: string }>,
    maxTokens: number,
  ): Promise<string | null> {
    const transcriptChars = Math.max(0, maxTokens - SUMMARY_SESSION_RESERVE_TOKENS) * 4;
    const transcript = droppedTurns.map(turn => `${turn.role}: ${turn.content}`).join('\n').slice(-transcriptChars);
    await this.resetConversation('', { history: [] });
    return summarizeSession(
      (text, cbs) => this.sendMessage(text, cbs),
      this.isAvailable() && this.loaded,
      (h) => { const p = this.currentToolCallHandler; this.currentToolCallHandler = h; return () => { this.currentToolCallHandler = p; }; },
      () => this.stopGeneration(),
      transcript,
    );
  }

  // ---------------------------------------------------------------------------
  // warmup — send a throwaway prompt to prime GPU/NPU shader caches
  // ---------------------------------------------------------------------------

  async warmup(): Promise<void> {
    if (!this.isAvailable() || !this.loaded) return;
    // The NPU runs graphs compiled ahead of time: there is no shader cache to prime, and the
    // throwaway turn only delays the first real reply.
    if (this.onProvenNpu()) {
      logger.log(TAG, 'warmup — skipped on npu');
      return;
    }
    logger.log(TAG, 'warmup — starting');
    try {
      await this.resetConversation('');
      await new Promise<void>((resolve) => {
        let pieces = 0;
        this.sendMessage('Hi', {
          // The first words prime the chip. A model that never ends its reply held the person's own first
          // message for 104 s, until its whole context was full (iPhone 17 Pro Max, 30 Dec 2026).
          onToken: () => { if (++pieces === WARMUP_MAX_PIECES) this.stopGeneration().then(resolve, resolve); },
          onReasoning: () => {},
          onComplete: () => resolve(),
          onError: () => resolve(),
        });
      });
      // Clear warmup state so first real message gets a fresh conversation
      this.activeConversationId = null;
      this.activeSystemPrompt = null;
      logger.log(TAG, 'warmup — done');
    } catch (e) {
      logger.log(TAG, `warmup — error (ignored): ${String(e)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // sendMessage — sends current turn only, library holds history
  // ---------------------------------------------------------------------------

  async sendMessage(
    text: string,
    callbacks: LiteRTGenerationCallbacks,
    media?: { imageUris?: string[]; audioUris?: string[] },
  ): Promise<void> {
    if (!this.isAvailable() || !this.loaded) { callbacks.onError(new Error('No LiteRT model loaded')); return; }
    // An engine without vision or audio (a TPU load that dropped to text-only) would have native
    // discard the media without a word — an audio-only turn would even reach the model as empty
    // text. Every generation path sends through here, after any lazy load, so refuse it once, here.
    if (media?.imageUris?.some(Boolean) && !this.modelSupportsVision) {
      logger.log(TAG, 'sendMessage — refused images: the loaded engine has no vision');
      callbacks.onError(new Error(this.visionDropped
        ? "This model can't read pictures on this phone's chip. Remove the picture to send."
        : "This model can't read pictures. Remove the picture to send."));
      return;
    }
    if (media?.audioUris?.some(Boolean) && !this.modelSupportsAudio) {
      logger.log(TAG, 'sendMessage — refused audio: the loaded engine has no audio input');
      callbacks.onError(new Error(this.audioDropped
        ? "This model can't hear audio on this phone's chip. Remove the recording to send."
        : "This model can't hear audio. Remove the recording to send."));
      return;
    }

    // Reset accumulators
    this.currentContent = '';
    this.currentReasoning = '';
    // currentToolCallHandler is set by generateRaw before sendMessage is called

    // Wall-clock tracking
    const sendStart = Date.now();
    let firstTokenTime: number | undefined;
    let jsDecodeTokenCount = 0;
    const __wire: Array<{ ch: string; t: string }> = []; // [WIRE] raw per-event capture from-device

    // Register event listeners for this generation
    this.clearSubscriptions();
    this.endStoppedTurn = () => callbacks.onComplete(this.currentContent, this.currentReasoning);
    this.subscriptions = [
      this.emitter!.addListener(EVENT_TOKEN, (token: string) => {
        firstTokenTime ??= Date.now();
        jsDecodeTokenCount++;
        if (__wire.length < 500) __wire.push({ ch: 'token', t: token }); // [WIRE]
        this.currentContent += token;
        callbacks.onToken(token);
      }),
      this.emitter!.addListener(EVENT_THINKING, (token: string) => {
        firstTokenTime ??= Date.now();
        if (__wire.length < 500) __wire.push({ ch: 'thinking', t: token }); // [WIRE]
        this.currentReasoning += token;
        callbacks.onReasoning(token);
      }),
      this.emitter!.addListener(EVENT_COMPLETE, (benchmarkJson: string) => {
        logger.log(TAG, `sendMessage — complete, content=${this.currentContent.length} chars`);
        // [WIRE] Full raw event stream + accumulated content/reasoning, for real-format fixtures.
        // Shape only: the reply and reasoning never go in the log.
        logger.log(`[WIRE-LITERT] ${JSON.stringify({ events: __wire.length, contentLength: this.currentContent.length, reasoningLength: this.currentReasoning.length })}`);
        this.clearSubscriptions();

        this.currentToolCallHandler = null;

        // Parse native benchmark stats for accurate token counts
        let nativePrefillCount = 0;
        let nativeDecodeCount = jsDecodeTokenCount;
        // The engine's own speeds (LiteRT-LM getBenchmarkInfo), when it measured them.
        let native: Record<string, number> = {};
        let endedEarly = false;
        let finishReason: string | undefined;
        if (benchmarkJson) {
          try {
            native = JSON.parse(benchmarkJson) as Record<string, number>;
            endedEarly = 'endedEarly' in native;
            finishReason = (native as { finishReason?: unknown }).finishReason as string | undefined;
            nativePrefillCount = native.prefillTokenCount ?? 0;
            nativeDecodeCount = native.decodeTokenCount ?? jsDecodeTokenCount;
          } catch { /* use JS fallback counts */ }
        }

        // Accumulate into cumulative context usage.
        // Reasoning/thinking tokens fill the KV cache but are not included in
        // nativeDecodeCount, so estimate them from character length.
        const reasoningTokenEstimate = Math.ceil(this.currentReasoning.length / 4);
        this.cumulativeTokens += nativePrefillCount + nativeDecodeCount + reasoningTokenEstimate;

        // Build wall-clock stats
        const completeTime = Date.now();
        let ttft: number | undefined;
        let decodeElapsed: number | undefined;
        if (firstTokenTime !== undefined) {
          ttft = (firstTokenTime - sendStart) / 1000;
          decodeElapsed = (completeTime - firstTokenTime) / 1000;
        }
        const decodeTokensPerSecond = writingSpeed(jsDecodeTokenCount, decodeElapsed ?? 0);

        const clock = { ttft, decodeTokensPerSecond, prefillTokensPerSecond: undefined };
        const speeds = liteRtReplySpeeds(native, clock);
        logger.log(`[LITERT-SPEED] ${JSON.stringify({ engine: { ttft: native.ttft, decode: native.decodeTokensPerSecond, prefill: native.prefillTokensPerSecond }, clock: { ttft, decode: decodeTokensPerSecond }, shown: speeds })}`);
        const wallClockStats: LiteRTBenchmarkStats = {
          ttft: speeds.ttft,
          decodeTokensPerSecond: speeds.decodeTokensPerSecond,
          prefillTokensPerSecond: speeds.prefillTokensPerSecond,
          prefillTokenCount: nativePrefillCount || jsDecodeTokenCount,
          decodeTokenCount: nativeDecodeCount,
          maxNumTokens: this.configuredMaxTokens,
          initTimeSeconds: 0,
          ...(endedEarly ? { endedEarly } : {}),
          // iOS says why it stopped. Android stops without a word when its context is full; its own count says so.
          ...((finishReason ? finishReason === 'max_tokens' : native.contextTokens >= this.configuredMaxTokens - CONTEXT_FULL_SLACK_TOKENS)
            ? { truncated: true } : {}),
        };

        callbacks.onComplete(this.currentContent, this.currentReasoning, wallClockStats);
      }),
      this.emitter!.addListener(EVENT_ERROR, (message: string) => {
        logger.log(TAG, `sendMessage — error: ${message}`);
        this.clearSubscriptions();
        // The native conversation keeps the failed turn (and, on the TPU, the prefill that ran
        // before the limit), so the next prepareConversation must rebuild it — e.g. the
        // compaction retry after a full context.
        this.invalidateConversation();

        this.currentToolCallHandler = null;
        callbacks.onError(new Error(message));
      }),
      this.emitter!.addListener(EVENT_TOOL_CALL, async (json: string) => {
        // Never the arguments: they can hold what the person asked for.
        logger.log(TAG, `sendMessage — tool call received: ${json.length}ch`);
        try {
          const { id, name, arguments: args } = JSON.parse(json) as {
            id: string;
            name: string;
            arguments: Record<string, unknown>;
          };
          const handler = this.currentToolCallHandler;
          const result = handler ? await handler(name, args) : 'Tool unavailable during this operation. Please respond directly without using tools.';
          logger.log(TAG, `sendMessage — responding to tool call id=${id} name=${name} resultLen=${result.length}`);
          await LiteRTModule.respondToToolCall(id, result);
        } catch (e) {
          logger.log(TAG, `sendMessage — tool call handling error: ${String(e)}`);
        }
      }),
    ];

    try {
      const normalizedImageUris = media?.imageUris?.filter(Boolean) ?? [];
      const normalizedAudioUris = media?.audioUris?.filter(Boolean) ?? [];
      if (normalizedAudioUris.length > 0 && normalizedImageUris.length > 0) {
        // Both modalities in one turn — a single audio branch would otherwise drop
        // the images (native buildSendContents emits image + audio + text together).
        await LiteRTModule.sendMessageWithMedia(text, normalizedImageUris, normalizedAudioUris);
      } else if (normalizedAudioUris.length > 0) {
        await LiteRTModule.sendMessageWithAudio(text, normalizedAudioUris);
      } else if (normalizedImageUris.length > 0) {
        await LiteRTModule.sendMessageWithImages(text, normalizedImageUris);
      } else {
        await LiteRTModule.sendMessage(text, null);
      }
    } catch (e) {
      this.clearSubscriptions();
      this.invalidateConversation();
      const err = e instanceof Error ? e : new Error(String(e));
      logger.log(TAG, `sendMessage — native error: ${err.message}`);
      callbacks.onError(err);
    }
  }

  // ---------------------------------------------------------------------------
  // generateRaw — used by the tool loop only.
  // Wraps sendMessage into a Promise<string>. No chat store interaction.
  // ---------------------------------------------------------------------------

  async generateRaw(
    text: string,
    media?: { imageUris?: string[]; audioUris?: string[] },
    handlers?: GenerateRawHandlers,
  ): Promise<string> {
    const { imageUris, audioUris } = media ?? {};
    const { onToken, onToolCall, onReasoning } = handlers ?? {};
    logger.log(TAG, `generateRaw — text=${text.length}ch, hasToolHandler=${!!onToolCall}, imageCount=${imageUris?.length ?? 0}, audioCount=${audioUris?.length ?? 0}`);
    this.currentToolCallHandler = onToolCall ?? null;
    return new Promise((resolve, reject) => {
      this.sendMessage(text, {
        onToken: t => onToken?.(t),
        onReasoning: t => onReasoning?.(t),
        onComplete: (fullContent, _reasoning, stats) => {
          logger.log(TAG, `generateRaw — complete, response=${fullContent.length}ch`);
          this._lastBenchmarkStats = stats;
          resolve(fullContent);
        },
        onError: (err) => {
          logger.log(TAG, `generateRaw — error: ${err.message}`);
          this.currentToolCallHandler = null;
          reject(err);
        },
      }, { imageUris, audioUris }).catch(reject);
    });
  }

  // ---------------------------------------------------------------------------
  // generateToolSelection — one-shot, tools-free routing pass for the LiteRT
  // two-pass tool selector. Runs on a throwaway native session so it never
  // pollutes a real chat's history/KV, then drops that session so pass 2 rebuilds
  // the real conversation. Deterministic (temperature 0).
  // ---------------------------------------------------------------------------

  async generateToolSelection(systemPrompt: string, userText: string): Promise<string> {
    await this.prepareConversation('__tool_select__', systemPrompt, {
      samplerConfig: { temperature: 0, topK: 1, topP: 1 },
      tools: [],
      history: [],
    });
    try {
      // No onToolCall handler -> pure text, the model cannot call tools here.
      return await this.generateRaw(userText, undefined, {});
    } finally {
      this.invalidateConversation();
      // Choosing tools is not the reply: its figures and cut-off mark must not show on the reply that follows.
      this.clearLastBenchmarkStats();
    }
  }

  // ---------------------------------------------------------------------------
  // stopGeneration
  // ---------------------------------------------------------------------------

  async stopGeneration(): Promise<void> {
    if (!this.isAvailable()) return;
    logger.log(TAG, 'stopGeneration');
    const endTurn = this.endStoppedTurn;
    this.clearSubscriptions();
    endTurn?.(); // the stopped turn ends with what streamed
    // Don't null activeConversationId — the native conversation is still loaded and
    // its KV cache still reflects cumulativeTokens. Clearing the id would force the
    // next prepareConversation to classify the same conversation as "new", falling
    // back to incomingEstimate (which sums all JS history) and triggering an unnecessary
    // compaction. Caller can invalidate explicitly via invalidateConversation() if
    // the message rewind requires a fresh native conversation.
    try { await LiteRTModule.stopGeneration(); }
    catch (e) { logger.log(TAG, `stopGeneration — error (ignored): ${String(e)}`); }
  }

  // ---------------------------------------------------------------------------
  // unloadModel — expensive: closes Conversation + Engine
  // ---------------------------------------------------------------------------

  async unloadModel(): Promise<void> {
    if (!this.isAvailable()) return;
    logger.log(TAG, 'unloadModel');
    this.engineEpoch++;
    // A side call cut off here ends with what it has: the next turn waits for it to be over.
    const endSide = this.inSide ? this.endStoppedTurn : null;
    this.clearSubscriptions();
    endSide?.();
    this.currentToolCallHandler = null;
    this.activeConversationId = null;
    this.activeSystemPrompt = null;
    this.activeToolsJson = null;
    this.activeSamplerJson = null;
    this.cumulativeTokens = 0;
    this.configuredMaxTokens = 4096;
    try {
      await LiteRTModule.unloadModel();
    } catch (e) {
      logger.log(TAG, `unloadModel — error (ignored): ${String(e)}`);
    } finally {
      this.loaded = false;
      this.loadedModelPath = null;
      this.modelSupportsAudio = false;
      this.modelSupportsVision = false;
      this.activeBackend = null;
    }
  }

  // ---------------------------------------------------------------------------
  // State queries
  // ---------------------------------------------------------------------------

  isModelLoaded(): boolean {
    return this.loaded;
  }

  getLoadedModelPath(): string | null {
    return this.loaded ? this.loadedModelPath : null;
  }

  isNPU(): boolean {
    return this.activeBackend === 'npu';
  }

  getActiveBackend(): LiteRTBackend | null {
    return this.activeBackend;
  }

  /** The backend the current load asked for (the NPU for a Tensor build), or null with nothing loaded. */
  getRequestedBackend(): LiteRTBackend | null {
    return this.loaded ? this.requestedBackend : null;
  }

  /** A new reply starts: the last one's figures and cut-off mark are not its own. */
  clearLastBenchmarkStats(): void {
    this._lastBenchmarkStats = undefined;
  }

  getLastBenchmarkStats(): LiteRTBenchmarkStats | undefined {
    return this._lastBenchmarkStats;
  }

  getContextUsage(): { used: number; max: number } {
    return { used: this.cumulativeTokens, max: this.configuredMaxTokens };
  }

  isAvailable(): boolean {
    return !!LiteRTModule;
  }

  /**
   * Force the next prepareConversation call to reset native history.
   * Call before regeneration or edit — the JS message array is being rewound,
   * so the native conversation must start fresh from that point.
   */
  invalidateConversation(): void {
    this.activeConversationId = null;
  }

  /**
   * The Pixel 11's NPU (Tensor G6), where two open conversations ran 15 turns with no loss or crash. The
   * Pixel 10's, and LiteRT's GPU and CPU, have not run that yet, and a crash in a driver closes the app.
   */
  private onProvenNpu(): boolean {
    return this.activeBackend === 'npu' && liteRtNpuSocOf(this.loadedModelPath ?? '') === 'tensorg6';
  }

  /**
   * Run a side call (the next-message suggestion) in a conversation of its own. Native parks the
   * chat's prefilled conversation and hands it back after, so the chat's next turn does not
   * prefill its system prompt, tools and history again. Elsewhere than on a proven NPU, and without
   * native support, the chat's conversation is rebuilt on its next turn, as before.
   */
  async runSide<T>(run: () => Promise<T>): Promise<T> {
    const sideConversation = LiteRTModule?.useSideConversation as ((on: boolean) => Promise<boolean>) | undefined;
    if (!sideConversation || !this.onProvenNpu()) {
      try { return await run(); } finally { this.invalidateConversation(); }
    }
    const kept = {
      id: this.activeConversationId,
      system: this.activeSystemPrompt,
      tools: this.activeToolsJson,
      sampler: this.activeSamplerJson,
      tokens: this.cumulativeTokens,
    };
    let release: () => void = () => {};
    const previous = this.sideDone;
    this.sideDone = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const epoch = this.engineEpoch;
    let parked = false;
    try {
      parked = await sideConversation(true);
      this.activeConversationId = null;
      this.inSide = true;
      return await run();
    } finally {
      this.inSide = false;
      try {
        // Unloading closed the parked conversation too, and the one in use now is another model's.
        const sameEngine = epoch === this.engineEpoch;
        const back = sameEngine && (await sideConversation(false));
        if (!sameEngine) {
          logger.log(TAG, 'runSide — the engine changed meanwhile, nothing to hand back');
        } else if (parked && back) {
          this.activeConversationId = kept.id;
          this.activeSystemPrompt = kept.system;
          this.activeToolsJson = kept.tools;
          this.activeSamplerJson = kept.sampler;
          this.cumulativeTokens = kept.tokens;
        } else {
          this.invalidateConversation();
        }
      } catch (e) {
        logger.log(TAG, `runSide — hand back failed, the next turn rebuilds: ${String(e)}`);
        this.invalidateConversation();
      }
      release();
    }
  }

  async getMemoryInfo(): Promise<LiteRTMemoryInfo | null> {
    if (!this.isAvailable()) return null;
    try { return await LiteRTModule.getMemoryInfo(); }
    catch (e) { logger.log(TAG, `getMemoryInfo — error: ${String(e)}`); return null; }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private clearSubscriptions(): void {
    this.subscriptions.forEach(s => s.remove());
    this.subscriptions = [];
    this.endStoppedTurn = null;
  }
}

export const liteRTService = new LiteRTService();
