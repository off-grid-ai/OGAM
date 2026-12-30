import RNFS from 'react-native-fs';
import { countTokens, forgetChat, load, loadedModel, run, unload, type ChatInput, type ChatParams, type ChatResult, type LoadedModel } from '@ogai/react-native';
import { Message, type DownloadedModel, type InferenceBackend } from '../types';
import { APP_CONFIG } from '../constants';
import { useAppStore } from '../stores/appStore';
import { buildCompletionParams, buildThinkingCompletionParams, describeGpuFallback, inferenceError, modelLoadError, recordGenerationStats, resolveGpuBackend, usesGpuForPictures } from './llmHelpers';
import { awaitMemoryReclaim } from './memoryBudget';
import { hardwareService } from './hardware';
import { formatLlamaMessages, buildOAIMessages } from './llmMessages';
import { dropMissingImageAttachments } from './llmImageInput';
import { modelBytesOnDisk, prepareModelLoad } from './llmLoadPlan';
import { placeChatModel } from './llmPlacement';
import { ensureNativeLogCapture, resetNativeLogCapture } from './llmNativeLog';
import { parseToolCall, ToolCallTokenFilter } from './llmToolGeneration';
import type { ToolCall } from './tools/types';
import type { MultimodalSupport, LLMPerformanceSettings, LLMPerformanceStats } from './llmTypes';
import type { StreamToken } from './llmStreamTypes';
import logger from '../utils/logger';
import { parseModelOutput, templateEmitsReasoning } from '../utils/messageContent';
import { copiedLoadEnded, copiedLoadStarted } from './lowMemoryLoads';
import { acceleratorLoadEnded, acceleratorLoadStarted } from './acceleratorCrashes';
import { loadPhoneFacts } from './ogaiEngine';
import { watchOtherWork } from './replySteps';

export type { StreamToken };
type StreamCallback = (data: StreamToken) => void;
type CompleteCallback = (result: { content: string; reasoningContent: string }) => void;

/** The chat model in memory, as OGAI-E loaded it, with what the app decided for it. */
interface ChatModel {
  /** The files the app asked for. */
  path: string;
  projector?: string;
  engine: LoadedModel;
  /** Loaded mapped because a copy would not fit in free RAM: slower, but loaded. */
  lowMemory: boolean;
  /** The vision projector loaded beside the model, in bytes (0: none). It is given back with the model. */
  projectorBytes: number;
  /** GPU layers the settings asked for. More than 0 with none in use means the load moved to the CPU. */
  requestedGpuLayers: number;
  /** The chip this model was kept off, because loading on it closed the app before. */
  crashedChip: InferenceBackend | null;
  /** The chip this model was kept off, because it answered this model wrongly when measured. */
  wrongChip: InferenceBackend | null;
}

const NO_STATS: LLMPerformanceStats = { lastTokensPerSecond: 0, lastDecodeTokensPerSecond: 0, lastTimeToFirstToken: 0, lastGenerationTime: 0, lastTokenCount: 0 };
const settled = (work: Promise<unknown>): Promise<void> => work.then(() => { }, () => { });

/** Where chats were kept before OGAI-E kept them itself: hundreds of MB nothing reads any more. */
const OLD_SESSIONS = `${RNFS.CachesDirectoryPath}/llm-sessions`;
async function removeOldSessions(): Promise<void> {
  try {
    if (await RNFS.exists(OLD_SESSIONS)) await RNFS.unlink(OLD_SESSIONS);
  } catch (error) {
    logger.warn('[LLM] The old saved chats could not be removed:', error);
  }
}

/** Chats on a GGUF model. OGAI-E's SDK runs them; this decides what this phone and the person's settings allow. */
class LLMService {
  private model: ChatModel | null = null;
  /** The chat the next reply belongs to. OGAI-E keeps what the model has read of it. */
  private conversationId: string | null = null;
  private performanceStats: LLMPerformanceStats = NO_STATS;
  private currentSettings: LLMPerformanceSettings = { nThreads: 4, nBatch: 512, contextLength: 2048 };
  /** The reply being written, from its first check of the messages to its last word. */
  private active: { stop: AbortController; done: Promise<void> } | null = null;
  /** Stops asked for so far. One that lands while a failed model is loaded again still counts for its reply. */
  private stops = 0;
  /** True from the moment a release begins; no new reply may start on the old model. */
  private releasing = false;
  /** One load or unload at a time. */
  private loads: Promise<unknown> = Promise.resolve();

  private inLoadTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.loads.then(work);
    this.loads = settled(turn);
    return turn;
  }

  loadModel(modelPath: string, mmProjPath?: string, opts?: { override?: boolean }): Promise<void> {
    return this.inLoadTurn(() => this.replaceWith(modelPath, mmProjPath, opts));
  }

  /** Put this model in memory in place of the one there. The caller holds the load turn. */
  private async replaceWith(modelPath: string, mmProjPath?: string, opts?: { override?: boolean }): Promise<void> {
    if (this.model?.path === modelPath && this.isContextUsable()) return;
    // Check the new model fits BEFORE releasing the current one: a refused switch must leave the chat on the
    // model it had, not on nothing. The current model's memory is counted as coming back. A model that stopped
    // answering is replaced the same way, even for the same file.
    const before = this.model;
    // A model in low-memory mode holds its weights as file pages, which already count as free. Its vision
    // projector is a copy either way, and can outweigh it (MiniCPM-V 4.6: 0.5 GB and 1.1 GB).
    const weightsBack = before && !before.lowMemory ? await modelBytesOnDisk(before.path) : 0;
    const plan = await prepareModelLoad(modelPath, opts?.override, weightsBack + (before?.projectorBytes ?? 0), mmProjPath);
    if (before) {
      logger.log('[LLM] Releasing the previous model before loading the new one');
      await this.release();
    }
    let mmproj = mmProjPath;
    if (mmproj && !await RNFS.exists(mmproj)) { logger.warn('[LLM] MMProj file not found, disabling vision support'); mmproj = undefined; }
    await this.loadPlanned(modelPath, mmproj, plan);
  }

  /** A chip failed under the model. It comes back the way every model does: memory checked, one load at a time, and
   *  a crash remembered. A model chosen meanwhile stays, and the chat goes on where it was. */
  private revive({ path, projector }: ChatModel): Promise<void> {
    return this.inLoadTurn(async () => {
      if (this.model?.path !== path) throw new Error('No model loaded');
      const chat = this.conversationId;
      await this.replaceWith(path, projector);
      this.conversationId ??= chat;
    });
  }

  private async loadPlanned(modelPath: string, mmproj: string | undefined, plan: Awaited<ReturnType<typeof prepareModelLoad>>): Promise<void> {
    const { params, fileSize, projectorFileSize } = plan;
    // Read the chip once, so the first reply can already say where it ran.
    loadPhoneFacts().catch(error => logger.warn(`[OGAI-E] phone facts unavailable: ${String(error)}`));
    // eslint-disable-next-line no-void
    void removeOldSessions();
    const place = await placeChatModel({ path: modelPath, bytes: fileSize, projectorBytes: projectorFileSize, gpuLayers: params.nGpuLayers });
    const { devices, chip } = place;
    logger.log(`[LLM] Loading model: ${JSON.stringify({ modelPath, devices, mmproj, load: params.load })}`);
    // A load that kills the app leaves a marker. On a chip, the chip is to blame; a copy into memory was stopped
    // for memory, and that model then starts mapped (lowMemoryLoads).
    if (chip) await acceleratorLoadStarted(chip, modelPath);
    else if (params.copiesWeights) await copiedLoadStarted(modelPath);
    ensureNativeLogCapture();
    resetNativeLogCapture();
    let engine: LoadedModel;
    try {
      engine = await load({
        type: 'chat',
        model: modelPath,
        devices,
        // The app has already checked each chip on the list for this model, with what was measured on this phone.
        verified_devices: devices.filter(device => device !== 'cpu'),
        load: { ...params.load, gpu_layers: place.gpuLayers, projector_on_gpu: usesGpuForPictures() },
        ...(mmproj ? { mmproj } : {}),
      });
    } catch (error) {
      throw modelLoadError(error, params.ctxLen);
    } finally {
      if (chip) await acceleratorLoadEnded(chip);
      else if (params.copiesWeights) await copiedLoadEnded();
    }
    if (mmproj && !engine.vision && !engine.audio) logger.warn('[LLM] The projector did not load; it may not fit this model');
    this.currentSettings = { nThreads: params.nThreads, nBatch: params.nBatch, contextLength: engine.context };
    this.conversationId = null;
    this.model = {
      path: modelPath, ...(mmproj ? { projector: mmproj } : {}), engine, lowMemory: params.lowMemory, requestedGpuLayers: params.nGpuLayers,
      projectorBytes: engine.vision || engine.audio ? projectorFileSize : 0,
      crashedChip: place.crashedChip, wrongChip: place.wrongChip,
    };
    useAppStore.getState().setModelMaxContext(engine.trained_context ?? null);
    const { ran_on, gpu_layers, engine_devices, vision, tools, context, trained_context } = engine;
    logger.log(`[LLM] Model loaded: ${JSON.stringify({ ran_on, gpu_layers, engine_devices, vision, tools, thinking: this.supportsThinking(), context, trained_context })}`);
  }

  /** Free the model. The caller holds the load turn. */
  private async release(): Promise<void> {
    if (!this.model) return;
    this.releasing = true;
    try {
      // A reply that is still preparing its messages has not reached the engine, so it is waited for here.
      this.active?.stop.abort();
      await this.active?.done;
      await unload('chat');
      // The engine returns before the OS has the pages back. A load that starts at once stacks both models'
      // memory: a reload with about 2 GB free ground to 0 tok/s and died (14 Jul 2026).
      await awaitMemoryReclaim(() => hardwareService.getProcessMemory());
      useAppStore.getState().setModelMaxContext(null);
      this.model = null;
      this.conversationId = null;
    } finally {
      this.releasing = false;
    }
  }

  unloadModel(): Promise<void> { return this.inLoadTurn(() => this.release()); }

  isModelLoaded(): boolean { return this.model !== null; }
  /** The loaded model runs in low-memory mode (mapped, no repack): slower until memory frees up. */
  isLowMemoryMode(): boolean { return this.model?.lowMemory ?? false; }
  /** The model still answers. False after a chip failed under it; the next load replaces it. */
  isContextUsable(): boolean { return this.model !== null && loadedModel('chat')?.ready === true; }
  getLoadedModelPath(): string | null { return this.model?.path ?? null; }
  /** Billions of parameters, as the engine counts them. Null when it does not say. */
  getLoadedParamsBillions(): number | null { const n = this.model?.engine.parameters; return n ? n / 1e9 : null; }
  getMultimodalSupport(): MultimodalSupport | null { return this.model && { vision: this.model.engine.vision, audio: this.model.engine.audio }; }
  supportsVision(): boolean { return this.model?.engine.vision ?? false; }
  supportsToolCalling(): boolean { return this.model?.engine.tools ?? false; }
  /** The model's own chat format writes its thinking apart from the answer. */
  supportsThinking(): boolean { return templateEmitsReasoning(this.model?.engine.chat_template) && this.loadedModelRecord()?.reasoning !== false; }
  isThinkingEnabled(): boolean { return this.supportsThinking() && useAppStore.getState().settings.thinkingEnabled; }
  /** The downloaded-model record for the file this engine holds. */
  private loadedModelRecord(): DownloadedModel | undefined {
    const path = this.model?.path;
    return path ? useAppStore.getState().downloadedModels.find(m => m.filePath === path) : undefined;
  }
  isGemma4Model(): boolean { return /gemma-?4/i.test(this.model?.path ?? ''); }

  private usableModel(): ChatModel {
    if (!this.model || this.releasing) throw new Error('No model loaded');
    return this.model;
  }

  /** One reply at a time, stoppable from its first moment to its last. */
  private async reply<T>(write: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const model = this.usableModel();
    if (this.active) throw new Error('Generation already in progress');
    const stop = new AbortController();
    if (!this.isContextUsable()) {
      const { stops } = this;
      await this.revive(model);
      if (this.active) throw new Error('Generation already in progress');
      if (this.stops !== stops) stop.abort();
    }
    const work = write(stop.signal);
    // Free again before anyone who waited for it goes on.
    const done = settled(work).then(() => { this.active = null; });
    this.active = { stop, done };
    try { return await work; } finally { await done; }
  }

  /** The one place a chat model is asked anything. */
  private async ask(
    messages: Message[],
    params: ChatParams,
    how: { signal: AbortSignal; input?: Partial<ChatInput>; opening?: string; sideJob?: boolean; unmeasured?: boolean; onStream?: StreamCallback },
  ): Promise<ChatResult> {
    const model = this.usableModel();
    const { signal, onStream } = how;
    const usable = await dropMissingImageAttachments(messages);
    const input: ChatInput = {
      messages: [
        ...buildOAIMessages(usable, { images: model.engine.vision, audio: model.engine.audio }),
        ...(how.opening !== undefined ? [{ role: 'assistant', content: how.opening }] : []),
      ],
      ...how.input,
    };
    const session = how.sideJob ? null : this.conversationId;
    logger.log(`[LLM] Asking: ${JSON.stringify({ messages: input.messages?.length, tools: input.tools?.length ?? 0, sideJob: !!how.sideJob, params })}`);
    const alone = watchOtherWork();
    let result: ChatResult;
    try {
      result = await run(
        { type: 'chat', model: model.engine.path, input: { ...input }, params: { ...params }, ...(session ? { session } : {}) },
        {
          signal,
          onToken: content => onStream?.({ content }),
          onReasoning: reasoningContent => onStream?.({ reasoningContent }),
        },
      );
    } catch (error) {
      throw inferenceError(error);
    } finally {
      // A model whose chip failed is loaded again by the engine, and may sit on another chip now.
      this.model = { ...model, engine: loadedModel('chat') ?? model.engine };
    }
    const { finish_reason: end, usage, timings, ran_on } = result;
    // Shape only: the reply, its thinking and tool arguments never go in the log.
    logger.log(`[LLM] Answered: ${JSON.stringify({ end, usage, timings, ran_on, text: result.text.length, reasoning: result.reasoning?.length ?? 0, toolCalls: result.tool_calls?.length ?? 0 })}`);
    // A short utility reply is not the one the chat shows its speed and its end for.
    if (how.unmeasured) return result;
    this.performanceStats = {
      ...recordGenerationStats(timings.ms, timings.first_token_ms ?? 0, usage.completion_tokens),
      lastPromptTokenCount: usage.prompt_tokens,
      lastTruncated: end === 'length' || end === 'context_full',
      lastEndedEarly: end === 'ended_early',
      lastProcessorShare: alone() ? ran_on.processor_share : undefined,
    };
    // No room for even a first word: the chat has to get shorter. Words that were written stay, as a reply cut off.
    if (end === 'context_full' && !result.text && !result.reasoning && !result.tool_calls?.length) throw new Error('Context is full');
    return result;
  }

  private chatParams(settings: Parameters<typeof buildCompletionParams>[0] & { reasoningBudget?: number }, thinking: boolean): ChatParams {
    return {
      ...buildCompletionParams(settings),
      ...buildThinkingCompletionParams(thinking, this.isGemma4Model(), settings.reasoningBudget, settings.maxTokens),
    };
  }

  generateResponse(messages: Message[], options?: { onStream?: StreamCallback; onComplete?: CompleteCallback; disableThinking?: boolean; maxTokens?: number; sideJob?: boolean }): Promise<string> {
    const { onStream, onComplete, disableThinking, maxTokens, sideJob } = options ?? {};
    return this.reply(async signal => {
      const { settings } = useAppStore.getState();
      // A caller may turn thinking off whatever the setting (rewriting an image prompt is not a reasoning task: it
      // leaked "Thinking Process:..." into the prompt), or need more room than the chat setting gives.
      const params = this.chatParams(maxTokens ? { ...settings, maxTokens } : settings, this.isThinkingEnabled() && !disableThinking);
      const { text, reasoning } = await this.ask(messages, params, { signal, onStream, sideJob });
      onComplete?.({ content: text, reasoningContent: reasoning ?? '' });
      return text;
    });
  }

  generateResponseWithTools(messages: Message[], options: { tools: any[]; toolChoice?: 'auto' | 'none'; onStream?: StreamCallback; onComplete?: CompleteCallback }): Promise<{ fullResponse: string; toolCalls: ToolCall[]; interrupted?: boolean }> {
    const { tools, toolChoice = 'auto', onStream, onComplete } = options;
    return this.reply(async signal => {
      const params = this.chatParams(useAppStore.getState().settings, this.isThinkingEnabled());
      // Gemma 4 also writes its tool calls as text in the reply; the call itself is read by the engine.
      const filter = this.isGemma4Model() ? new ToolCallTokenFilter() : null;
      let shown = '';
      const result = await this.ask(messages, params, {
        signal, input: { tools, tool_choice: toolChoice },
        onStream: ({ content, reasoningContent }) => {
          if (reasoningContent) onStream?.({ reasoningContent });
          const visible = content && filter ? filter.process(content) : content;
          if (!visible) return;
          shown += visible;
          onStream?.({ content: visible });
        },
      });
      const fullResponse = shown || result.text;
      onComplete?.({ content: fullResponse, reasoningContent: result.reasoning ?? '' });
      // A stopped turn is said to be one: the tool loop took its empty answer for a normal one and wrote another.
      return { fullResponse, toolCalls: (result.tool_calls ?? []).map(parseToolCall), interrupted: result.finish_reason === 'stopped' };
    });
  }

  /**
   * A reply with a hard token cap for a side job (a summary, tool routing). Returns the answer only, with thinking
   * off: left to the template's default, Gemma 4 spent the whole cap thinking, so a chat's summary was its raw
   * thoughts and the router never answered (iPhone, 25 Dec 2026). A model that thinks anyway and never answers
   * returns '', and each caller keeps what it had.
   */
  generateWithMaxTokens(messages: Message[], maxTokens: number): Promise<string> {
    return this.reply(async signal => {
      const params = this.chatParams({ ...useAppStore.getState().settings, maxTokens }, false);
      const { text } = await this.ask(messages, params, { signal, sideJob: true, unmeasured: true });
      return parseModelOutput(text).answer.trim();
    });
  }

  /** Carry on an assistant reply whose start is already written. Returns only the new text. */
  continueAfter(messages: Message[], opening: string, maxTokens: number): Promise<string> {
    return this.reply(async signal => {
      const params = this.chatParams({ ...useAppStore.getState().settings, maxTokens }, false);
      const { text } = await this.ask(messages, params, { signal, opening, input: { continue: true }, sideJob: true, unmeasured: true });
      return text.trim();
    });
  }

  /** Ephemeral, tools-free routing pass for two-pass tool selection (not user-facing). */
  generateToolSelection(systemPrompt: string, userText: string): Promise<string> {
    return this.generateWithMaxTokens([
      { id: 'tool-select-sys', role: 'system', content: systemPrompt, timestamp: 0 },
      { id: 'tool-select-user', role: 'user', content: userText, timestamp: 0 },
    ], 64);
  }

  /**
   * Stop the reply, and wait until the engine has let go of it. It can't stop while it reads a long prompt (about
   * 9 s for 2.6k tokens on a phone), and a send in that time would find it busy.
   */
  async stopGeneration(): Promise<void> {
    this.stops += 1;
    this.active?.stop.abort();
    await this.active?.done;
  }
  /** Wait (bounded) until no reply is being written. Returns true when idle. */
  async waitForIdle(timeoutMs: number = 15000): Promise<boolean> {
    if (this.active) await Promise.race([this.active.done, new Promise(resolve => setTimeout(resolve, timeoutMs))]);
    return !this.active;
  }
  isCurrentlyGenerating(): boolean { return this.active !== null; }

  /** Make the model read its chat again from the start. */
  async clearKVCache(_clearData: boolean = false): Promise<void> {
    if (!this.model || this.releasing || this.active) return;
    try { await forgetChat(); } catch (e) { logger.log('[LLM] Clear cache error:', e); }
  }

  /** Name the chat the next replies belong to. OGAI-E puts back what the model had read of it. */
  async prepareConversationBoundary(conversationId: string): Promise<void> {
    if (this.conversationId === conversationId) return;
    this.usableModel();
    if (this.active) throw new Error('Model is still finishing the previous reply');
    this.conversationId = conversationId;
  }

  getGpuInfo() {
    const engine = this.model?.engine;
    const gpuLayers = engine?.gpu_layers ?? 0;
    return { gpu: gpuLayers > 0, gpuBackend: resolveGpuBackend(gpuLayers > 0, engine?.engine_devices ?? []), gpuLayers, reasonNoGPU: engine?.moved_because ?? '', movedToCpuBecause: engine?.moved_because };
  }
  /** What to tell the person when the GPU or NPU was asked for and the model is on the CPU. Null when nothing. */
  getBackendFallbackNotice(): string | null {
    if (!this.model) return null;
    const { engine, requestedGpuLayers, crashedChip, wrongChip } = this.model;
    return describeGpuFallback({
      requestedGpuLayers, activeGpuLayers: engine.gpu_layers, crashedChip, wrongChip,
      gpuAttemptFailed: engine.ran_on.fallback_from.length > 0, engineMovedToCpu: !!engine.moved_because, engineReason: engine.moved_because,
    });
  }

  async getTokenCount(text: string): Promise<number> {
    const count = this.model ? await countTokens(text) : undefined;
    if (count === undefined) throw new Error('No model loaded');
    return count;
  }
  async getContextDebugInfo(messages: Message[]) {
    const formattedPrompt = formatLlamaMessages(messages, this.supportsVision(), this.model?.engine.audio ?? false);
    const estimatedTokens = this.model ? await this.getTokenCount(formattedPrompt).catch(() => Math.ceil(formattedPrompt.length / 4)) : 0;
    const maxContextLength = this.currentSettings.contextLength || APP_CONFIG.maxContextLength;
    return {
      originalMessageCount: messages.length, managedMessageCount: messages.length, truncatedCount: 0,
      formattedPrompt, estimatedTokens, maxContextLength, contextUsagePercent: (estimatedTokens / maxContextLength) * 100,
    };
  }
  getPerformanceSettings(): LLMPerformanceSettings { return { ...this.currentSettings }; }
  getPerformanceStats(): LLMPerformanceStats { return { ...this.performanceStats }; }
}
export const llmService = new LLMService();
