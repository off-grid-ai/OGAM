import { videoSeam } from '../bootstrap/videoSeam';
/** GenerationService - Handles LLM generation independently of UI lifecycle */
import { declineSetupAsks, leaveSetupAsks, useSetupAsks } from './selfSetup/setupAsks';
import { llmService } from './llm';
import { getActiveEngineService, prepareActiveConversation, stopAllTextEngines } from './engines';
import { activeModelService } from './activeModelService';
import { remoteServerManager } from './remoteServerManager';
import { useAppStore, useChatStore, useRemoteServerStore } from '../stores';
import { waitForChatsSaved } from '../stores/chatStore';
import { keepWaitingQuestions } from './waitingQuestions';
import { isLiteRTModel, Message, GenerationMeta, MediaAttachment } from '../types';
import type { MediaStyleKind } from '@offgrid/models';

/** A turn's picture and clip styles, fixed when it was sent. */
export type MediaStyleIds = Partial<Record<MediaStyleKind, string>>;
import { NO_RESPONSE_TEXT, runToolLoop } from './generationToolLoop';
import type { ToolResult } from './tools/types';
import { providerRegistry } from './providers';
import { contextCompactionService } from './contextCompaction';
import logger from '../utils/logger';
import { isNetworkFailure } from '../utils/networkFailure';
import { maybeScheduleSharePrompt, noteTurnNotGood, ratingAskAnswered } from '../utils/sharePrompt';
import { checkProPromptForText } from './proPrompt';
import { generationStarted, replyWordsShown, type GenerationMetrics, type Outcome } from './analytics/analytics';
import { textModelFacts } from './analytics/modelFacts';
import {
  buildGenerationMetaImpl,
  buildToolLoopHandlersImpl,
  prepareGenerationImpl,
  generateResponseImpl,
  keepShownPartialOnError,
  endAttemptForRetry,
  type GenerationRequest,
  type GenerationWithToolsRequest,
} from './generationServiceHelpers';
import {
  generateRemoteResponseImpl,
  generateRemoteWithToolsImpl,
} from './generationRemoteHelpers';
import {
  chatQueueHeld,
  chatQueueHoldAfter,
  markQueuedSendNow,
  takeNextQueued,
  type ChatQueueHold,
  type ChatQueueSignal,
} from '@offgrid/sync';

const SHARE_PROMPT_DELAY_MS = 1500;
type StreamChunk = string | { content?: string; reasoningContent?: string };
/** Tries of the same remote server after a dropped connection, before any other model. */
const NETWORK_RETRIES = 2;
const NETWORK_RETRY_MS = 1000;

type FallbackRoute =
  | { kind: 'remote'; serverId: string; id: string; name: string }
  | { kind: 'local'; id: string; name: string };

export interface QueuedMessage {
  id: string;
  conversationId: string;
  text: string;
  attachments?: MediaAttachment[];
  messageText: string;
  /** The modality the user forced for THIS send (force/disabled/auto). Carried through the queue so a
   *  message the user explicitly forced to image mode is dispatched as image on drain — never re-decided
   *  at 'auto' by resolveTurnKind (#510: a queued force-image send generated as text). */
  imageMode?: 'auto' | 'force' | 'disabled' | 'video';
  assistantEnabled?: boolean;
  /** The user asked for it to go at once: it goes first and on its own. */
  now?: boolean;
  /** The chat's picture and clip styles when it was sent, so a style change while it waits cannot change it. */
  styleIds?: MediaStyleIds;
  /** Sent while the first chat model was still downloading: it goes once a chat model is chosen. */
  waitsForModel?: boolean;
  /** The ids of every message merged into this turn. */
  ids?: string[];
  /** A spoken question that holds the voice floor while it waits (voiceSession.floorTurn()): its drain
   *  hands that floor back when no reply comes. */
  voiceTurn?: number;
}

/**
 * The next queued turn. Text follows the shared rule (messages queued in one chat go together, a
 * send-now message first); a queued video prompt is always its own turn, never merged with text.
 */
function takeNextQueuedTurn(queue: QueuedMessage[]): { batch: QueuedMessage[]; rest: QueuedMessage[] } {
  const next = queue.find(entry => entry.now) ?? queue[0];
  if (next?.imageMode === 'video') return { batch: [next], rest: queue.filter(entry => entry !== next) };
  const { batch } = takeNextQueued(queue.filter(entry => entry.imageMode !== 'video'));
  return { batch, rest: queue.filter(entry => !batch.includes(entry)) };
}

export interface GenerationState {
  isGenerating: boolean;
  isThinking: boolean;
  conversationId: string | null;
  streamingContent: string;
  startTime: number | null;
  queuedMessages: QueuedMessage[];
  /** The queued messages whose turn has started and has not settled. */
  sendingTurn?: QueuedMessage[];
  /** Why the queue is waiting for the user: a Stop ('stop') or a failed reply ('failure'). */
  queueHold?: ChatQueueHold;
}

type GenerationListener = (state: GenerationState) => void;
type QueueProcessor = (item: QueuedMessage) => Promise<void>;

class GenerationService {
  private state: GenerationState = {
    isGenerating: false,
    isThinking: false,
    conversationId: null,
    streamingContent: '',
    startTime: null,
    queuedMessages: [],
  };

  private listeners: Set<GenerationListener> = new Set();
  private abortRequested: boolean = false;
  /** Monotonic owner for async generation setup. Stop invalidates work that is between awaits. */
  private generationAttempt: number = 0;
  /** Whether the last/active generation was stopped by the user — lets callers skip a
   *  "no response" retry prompt when the empty result was an intentional abort. */
  wasAborted(): boolean {
    return this.abortRequested;
  }
  private pendingStop: Promise<void> | null = null;
  private queueProcessor: QueueProcessor | null = null;
  /** A queued turn has been handed to the processor and has not settled yet. */
  private sendingQueuedTurn = false;
  private currentRemoteAbortController: AbortController | null = null;
  private remoteTimeToFirstToken: number | undefined;
  private contextUsage:
    | Pick<
        GenerationMeta,
        'contextPromptTokens' | 'contextWindowTokens' | 'contextEstimate'
      >
    | undefined;

  // Token batching — collect tokens and flush to UI at a controlled rate
  private tokenBuffer: string = '';
  private reasoningBuffer: string = '';
  private totalReasoningLength: number = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** How the last attempt ended, read once the whole turn (fallbacks included) settles. */
  private analyticsEnd: { outcome: Outcome; metrics: GenerationMetrics } | null = null;

  /** Get the current provider (local or remote) */
  private getCurrentProvider() {
    const activeServerId = useRemoteServerStore.getState().activeServerId;
    if (activeServerId) {
      return providerRegistry.getProvider(activeServerId);
    }
    return providerRegistry.getProvider('local');
  }

  /** Check if using a remote provider */
  private isUsingRemoteProvider(): boolean {
    const { activeServerId } = useRemoteServerStore.getState();
    const hasProvider = activeServerId ? providerRegistry.hasProvider(activeServerId) : false;
    const localLoaded = llmService.isModelLoaded();
    logger.log(`[REMOTE-SM] isUsingRemoteProvider? activeServerId=${activeServerId ?? 'none'} hasProvider=${hasProvider} localLoaded=${localLoaded}`);
    // The explicit remote selection is authoritative. A local resident can still
    // exist briefly while an earlier load drains; it must never steal this turn.
    // A persisted server without its registered provider is not ready yet.
    return !!activeServerId && hasProvider;
  }

  private flushTokenBuffer(): void {
    const store = useChatStore.getState();
    if (this.tokenBuffer) {
      store.appendToStreamingMessage(this.tokenBuffer);
      replyWordsShown();
      this.tokenBuffer = '';
    }
    if (this.reasoningBuffer) {
      store.appendToStreamingReasoningContent(this.reasoningBuffer);
      this.reasoningBuffer = '';
    }
    this.flushTimer = null;
  }

  private forceFlushTokens(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushTokenBuffer();
  }

  private normalizeStreamChunk(data: StreamChunk): {
    content?: string;
    reasoningContent?: string;
  } {
    return typeof data === 'string' ? { content: data } : data;
  }

  getState(): GenerationState {
    return { ...this.state };
  }

  /** A chat reply is using this phone's model, from its first step to its last: tool steps count too. */
  replyRunsOnThisPhone(): boolean {
    return this.state.isGenerating && !this.isUsingRemoteProvider();
  }

  isGeneratingFor(conversationId: string): boolean {
    return this.state.isGenerating && this.state.conversationId === conversationId;
  }

  subscribe(listener: GenerationListener): () => void {
    this.listeners.add(listener); listener(this.getState()); return () => this.listeners.delete(listener);
  }

  constructor() {
    // A card shown while another chat's question already waits.
    useSetupAsks.subscribe(() => this.leaveCardsForOtherChats());
  }

  private notifyListeners(): void {
    this.listeners.forEach(l => l(this.getState()));
  }

  private updateState(partial: Partial<GenerationState>): void {
    this.state = { ...this.state, ...partial };
    this.notifyListeners();
  }

  /** The turn's stored reply has an answer and was not cut off: a reply that was all thinking did not work. */
  private lastReplyAnswered(): boolean {
    const chat = useChatStore.getState().conversations.find(c => c.id === this.state.conversationId);
    const reply = chat?.messages[chat.messages.length - 1];
    if (reply?.role !== 'assistant') return true;
    const answer = reply.content.trim();
    if (reply.generationMeta?.truncated || answer === NO_RESPONSE_TEXT) return false;
    return !!(answer || reply.attachments?.length);
  }

  /** `good`: the reply finished on its own. A stopped one counts for Pro, never toward the rating ask. */
  private checkSharePrompt(delayMs = SHARE_PROMPT_DELAY_MS, good = true): void {
    const s = useAppStore.getState();
    s.incrementTextGenerationCount();
    if (good && this.lastReplyAnswered()) maybeScheduleSharePrompt({ variant: 'text', hasEngaged: ratingAskAnswered(s), delayMs });
    else noteTurnNotGood();
    checkProPromptForText(delayMs);
  }

  private buildToolLoopHandlers() {
    return buildToolLoopHandlersImpl(this);
  }
  private buildGenerationMeta(): GenerationMeta {
    return buildGenerationMetaImpl(this);
  }
  private async prepareGeneration(conversationId: string): Promise<boolean> {
    return prepareGenerationImpl(this, conversationId);
  }

  /** Generate a response for a conversation. Runs independently of UI lifecycle. */
  // Keep the existing positional callback argument for callers outside ChatScreen.
  // eslint-disable-next-line max-params
  async generateResponse(
    conversationId: string,
    messages: Message[],
    onFirstToken?: () => void,
    contextUsage?: GenerationRequest['contextUsage'],
  ): Promise<void> {
    logger.log(`[REMOTE-SM] generateResponse entry conv=${conversationId} msgs=${messages.length}`);
    return this.withTrackedModelFallback(conversationId, messages, async (route, prepared) => {
      const request = { conversationId, messages, onFirstToken, contextUsage,
        prepared, preservePartialOnError: false };
      if (route.kind === 'remote') await generateRemoteResponseImpl(this, request);
      else await generateResponseImpl(this, request);
    });
  }

  private fallbackRoutes(messages: Message[]): FallbackRoute[] {
    const remote = useRemoteServerStore.getState();
    const local = useAppStore.getState();
    const startedRemote = this.isUsingRemoteProvider();
    const selectedId = startedRemote ? remote.activeRemoteTextModelId : local.activeModelId;
    const selectedName = startedRemote
      ? remote.getActiveRemoteTextModel()?.name || selectedId || 'Remote model'
      : local.downloadedModels.find(model => model.id === selectedId)?.name ||
        'Local model';
    const needsVision = messages.some(message =>
      message.attachments?.some(attachment => attachment.type === 'image'),
    );
    const remoteRoutes = startedRemote
      ? remote.servers.flatMap(server =>
          (remote.discoveredModels[server.id] || [])
            .filter(
              model =>
                (server.id !== remote.activeServerId ||
                  model.id !== selectedId) &&
                (!needsVision || model.capabilities.supportsVision),
            )
            .map(model => ({
              kind: 'remote' as const,
              serverId: server.id,
              id: model.id,
              name: model.name,
            })),
        )
      : [];
    const localRoutes = local.downloadedModels
      .filter(
        model =>
          model.id !== selectedId &&
          (!needsVision ||
            (isLiteRTModel(model)
              ? model.liteRTVision
              : model.isVisionModel)),
      )
      .sort((a, b) => a.fileSize - b.fileSize)
      .map(model => ({
        kind: 'local' as const,
        id: model.id,
        name: model.name,
      }));
    return [
      startedRemote
        ? {
            kind: 'remote',
            serverId: remote.activeServerId || '',
            id: selectedId || '',
            name: selectedName,
          }
        : { kind: 'local', id: selectedId || '', name: selectedName },
      ...remoteRoutes,
      ...localRoutes,
    ];
  }

  /** One `generation_finished` per turn, however many fallback routes it took. */
  private async withTrackedModelFallback<T>(
    conversationId: string,
    messages: Message[],
    run: (route: FallbackRoute, prepared: boolean) => Promise<T>,
    canRetry: () => boolean = () => true,
  ): Promise<T | void> {
    const needsVision = messages.some(message =>
      message.attachments?.some(attachment => attachment.type === 'image'),
    );
    const endAnalytics = generationStarted(
      needsVision ? 'vision' : 'text',
      textModelFacts(this.isUsingRemoteProvider()),
    );
    this.analyticsEnd = null;
    try {
      const result = await this.withModelFallback(conversationId, messages, run, canRetry);
      const end = this.analyticsEnd as { outcome: Outcome; metrics: GenerationMetrics } | null;
      endAnalytics(end?.outcome ?? 'stopped', end?.metrics);
      return result;
    } catch (error) {
      endAnalytics('failed', { error });
      throw error;
    }
  }

  /** Another model may stand in for one reply. The model the person chose stays their choice. */
  private async withModelFallback<T>(
    conversationId: string,
    messages: Message[],
    run: (route: FallbackRoute, prepared: boolean) => Promise<T>,
    canRetry: () => boolean,
  ): Promise<T | void> {
    const routes = this.fallbackRoutes(messages);
    const chosenLocalId = useAppStore.getState().activeModelId;
    const stoodIn: FallbackRoute[] = [];
    try {
      return await this.tryRoutes({ routes, conversationId, run, canRetry, stoodIn });
    } finally {
      await this.backToChosen(routes[0], chosenLocalId, stoodIn);
    }
  }

  private async backToChosen(chosen: FallbackRoute, chosenLocalId: string | null, stoodIn: readonly FallbackRoute[]): Promise<void> {
    const last = stoodIn.at(-1);
    if (!last) return;
    const { activeServerId, activeRemoteTextModelId } = useRemoteServerStore.getState();
    const now = activeServerId ? activeRemoteTextModelId : useAppStore.getState().activeModelId;
    const nowOn = last.kind === 'remote' ? last.serverId : null;
    // They picked another model while this reply was written: that pick stands.
    if (now !== last.id || (activeServerId ?? null) !== nowOn) return;
    useAppStore.getState().setActiveModelId(chosenLocalId);
    if (chosen.kind === 'local') return;
    remoteServerManager.keepRemoteTextModel(chosen.serverId, chosen.id);
    // The server was asked to use another model: ask for theirs again. When it can't now, the next question asks.
    if (stoodIn.some(route => route.kind === 'remote' && route.serverId === chosen.serverId))
      await remoteServerManager.setActiveRemoteTextModel(chosen.serverId, chosen.id).catch(error =>
        logger.warn('[GenerationService] The chosen model could not be asked for again:', error),
      );
  }

  private async tryRoutes<T>({ routes, conversationId, run, canRetry, stoodIn }: {
    routes: readonly FallbackRoute[];
    conversationId: string;
    run: (route: FallbackRoute, prepared: boolean) => Promise<T>;
    canRetry: () => boolean;
    /** Filled with each model that took the chosen one's place. */
    stoodIn: FallbackRoute[];
  }): Promise<T | void> {
    let failedName = routes[0].name;
    let lastError: unknown;
    let prepared = false;
    // A server the network could not reach, after its retries: its other models would fail the same
    // way, and trying them would replace the model the person chose.
    const unreachable = new Set<string>();
    for (let index = 0; index < routes.length; index += 1) {
      const route = routes[index];
      if (route.kind === 'remote' && unreachable.has(route.serverId)) continue;
      if (index > 0) {
        try {
          if (route.kind === 'remote') {
            await remoteServerManager.setActiveRemoteTextModel(route.serverId, route.id);
            stoodIn.push(route);
          } else {
            await activeModelService.loadTextModel(route.id);
            // Loading a local fallback selects it. Clear the prior remote route
            // before an abort can return and leave both routes selected.
            remoteServerManager.clearActiveRemoteTextModel();
            stoodIn.push(route);
            if (this.abortRequested) return;
            await prepareActiveConversation(conversationId);
            if (this.abortRequested) return;
          }
        } catch (error) {
          if (this.abortRequested) return;
          lastError = error;
          continue;
        }
        if (this.abortRequested) return;
        this.clearAttemptStream();
        useChatStore.getState().addMessage(conversationId, {
          role: 'tool',
          toolName: 'model_fallback',
          content: `${failedName} could not answer. Trying ${route.name}.`,
        });
        prepared = this.state.isGenerating;
      }
      try {
        // A dropped connection is often a short hiccup: try the same server again before anything else.
        return await this.withNetworkRetries(route, () => run(route, prepared), canRetry, () => {
          prepared = this.state.isGenerating;
        });
      } catch (error) {
        if (this.abortRequested) return;
        if (route.kind === 'remote' && isNetworkFailure(error)) unreachable.add(route.serverId);
        if (contextCompactionService.isContextFullError(error)) {
          endAttemptForRetry(this, conversationId);
          throw error;
        }
        logger.warn(
          `[GenerationService] ${route.name} failed before model fallback: ${error instanceof Error ? error.message : String(error)}`,
        );
        lastError = error;
        failedName = route.name;
        if (!canRetry()) break;
      }
    }
    if (this.state.isGenerating) keepShownPartialOnError(this, conversationId);
    throw lastError;
  }

  /** Runs one route; a remote route the network could not reach before its reply began is tried again,
   *  up to NETWORK_RETRIES. */
  private async withNetworkRetries<T>(
    route: FallbackRoute,
    attempt: () => Promise<T>,
    canRetry: () => boolean,
    onRetry: () => void,
  ): Promise<T | void> {
    for (let retry = 0; ; retry += 1) {
      try {
        return await attempt();
      } catch (error) {
        // Only before the reply began: words already shown stay, as they always did.
        const nothingShown = !this.state.streamingContent && !this.tokenBuffer && !this.reasoningBuffer;
        const retryable =
          route.kind === 'remote' && isNetworkFailure(error) && nothingShown && retry < NETWORK_RETRIES && canRetry();
        if (this.abortRequested || !retryable) throw error;
        logger.warn(`[GenerationService] ${route.name} unreachable, trying again (${retry + 1}/${NETWORK_RETRIES})`);
        await new Promise(resolve => setTimeout(resolve, NETWORK_RETRY_MS * (retry + 1)));
        if (this.abortRequested) return;
        this.clearAttemptStream();
        onRetry();
      }
    }
  }

  /** Drops what a failed attempt streamed, so the next attempt starts on a clean reply. */
  private clearAttemptStream(): void {
    if (this.state.isGenerating) {
      this.forceFlushTokens();
      useChatStore.getState().resetStreamingSegment();
      this.updateState({ streamingContent: '', isThinking: true, startTime: Date.now() });
    }
    this.tokenBuffer = '';
    this.reasoningBuffer = '';
    this.totalReasoningLength = 0;
    this.remoteTimeToFirstToken = undefined;
  }

  /** Generate a response with tool calling support (LLM → tools → repeat, max 5 iterations). */
  async generateWithTools(
    conversationId: string,
    messages: Message[],
    options: {
      enabledToolIds: string[];
      projectId?: string;
      onToolCallStart?: (name: string, args: Record<string, any>) => void;
      onToolCallComplete?: (name: string, result: ToolResult) => void;
      onFirstToken?: () => void;
      contextUsage?: GenerationRequest['contextUsage'];
      assistantEnabled?: boolean;
    },
  ): Promise<import('./generationToolLoop').ToolLoopOutcome | void> {
    let toolStarted = false;
    const trackedOptions = {
      ...options,
      onToolCallStart: (name: string, args: Record<string, any>) => {
        toolStarted = true;
        options.onToolCallStart?.(name, args);
      },
      onToolCallComplete: (name: string, result: ToolResult) => {
        toolStarted = true;
        options.onToolCallComplete?.(name, result);
      },
    };
    return this.withTrackedModelFallback(
      conversationId,
      messages,
      async (route, prepared) => {
        if (route.kind === 'remote') {
          return generateRemoteWithToolsImpl(this, {
            conversationId,
            messages,
            options: {
              ...trackedOptions,
              prepared,
              preservePartialOnError: false,
            },
          });
        }
        const {
          enabledToolIds,
          projectId,
          contextUsage,
          assistantEnabled,
          ...callbacks
        } = trackedOptions;
        if (!prepared && !(await this.prepareGeneration(conversationId)))
          return;
        this.contextUsage = contextUsage;
        try {
          const outcome = await runToolLoop({
            conversationId,
            messages,
            enabledToolIds,
            projectId,
            assistantEnabled,
            callbacks,
            ...this.buildToolLoopHandlers(),
          });

          // If aborted, stopGeneration() already handled cleanup.
          logger.log(
            `[GenService][ToolLoop] runToolLoop done — aborted=${this.abortRequested}, streamingContent=${this.state.streamingContent?.length ?? 0}ch, tokenBuffer=${this.tokenBuffer?.length ?? 0}ch`,
          );
          if (!this.abortRequested) {
            this.forceFlushTokens();
            const store = useChatStore.getState();
            logger.log(
              `[GenService][ToolLoop] pre-finalize — streamingForConvId=${store.streamingForConversationId}, targetConvId=${conversationId}, streamingMsg=${store.streamingMessage?.length ?? 0}ch`,
            );
            const generationTime = this.state.startTime
              ? Date.now() - this.state.startTime
              : undefined;
            store.finalizeStreamingMessage(
              conversationId,
              generationTime,
              this.buildGenerationMeta(),
            );
            logger.log(
              `[GenService][ToolLoop] finalizeStreamingMessage called — convId=${conversationId}`,
            );
            this.checkSharePrompt();
            this.resetState();
          }
          await videoSeam.finishDeferred(
            conversationId,
            outcome.interrupted,
          );
          this.drainQueue();
          return outcome;
        } catch (error) {
          videoSeam.discardDeferred(conversationId);
          if (this.abortRequested) return;
          logger.error('[GenerationService] Tool generation error:', error);
          throw error;
        }
      },
      () => !toolStarted,
    );
  }

  /**
   * Keep whatever is ALREADY on screen. The source of truth is the store's streamingMessage (what the user
   * sees) — NOT generationService.state.streamingContent, which can be empty for LiteRT or after a state
   * reset while a partial is still rendered. If there's shown content, finalize it (an interrupted partial
   * is still the model's output); only clear when the stream is genuinely empty. Once tokens are shown, they
   * are never discarded (device 2026-07-14: Stop dropped the partial because the decision read the wrong source).
   */
  private keepShownPartialOrClear(generationTimeMs?: number): void {
    this.forceFlushTokens(); // flush any batched tokens to the store so a partial isn't lost to a pending timer
    const store = useChatStore.getState();
    const convId = store.streamingForConversationId;
    // There is NO case to discard shown output. finalizeStreamingMessage persists whatever streamed —
    // content OR reasoning (its own guard drops a genuinely-empty stream) — and resets the streaming state
    // either way, so it's a strict superset of clear. ALWAYS finalize when a conversation is streaming; only
    // clear when there is no streaming conversation at all (nothing was ever shown). The old check looked at
    // streamingMessage ONLY, so a reasoning-only partial (LiteRT still THINKING at stop) was wrongly cleared.
    const shownLen = (store.streamingMessage + store.streamingReasoningContent).trim().length;
    logger.log(`[STOP-SM] keepShownPartialOrClear convId=${convId ?? 'null'} shown=${shownLen}ch → ${convId ? 'finalize' : 'clear'}`);
    if (convId) {
      store.finalizeStreamingMessage(
        convId,
        generationTimeMs,
        this.buildGenerationMeta(),
        'cancelled',
      );
    } else {
      store.clearStreamingMessage();
    }
  }

  /** Stop the current generation. Returns partial content if any was generated. */
  async stopGeneration(): Promise<string> {
    // Told to stop, the engine at once hands over the words it still held, and they are kept with the rest. So it is told
    // first. Its reply ends after everything below has run.
    const engineStopped = this.state.isGenerating && !this.isUsingRemoteProvider()
      ? getActiveEngineService()?.stopGeneration()
      : undefined;
    // Set this even between native attempts. Conversation compaction runs after the
    // failed completion has reset `isGenerating`; Stop/Eject must still prevent its retry.
    this.abortRequested = true;
    this.generationAttempt += 1;
    // A setup card waiting on this reply answers no: the change never waits on a stopped reply.
    declineSetupAsks();
    // A fallback to a Desktop model may still be loading there: close that request too.
    remoteServerManager.stopModelSwitch();
    // A Stop holds what is queued (except a send-now message), whichever kind of run it stopped.
    this.state = { ...this.state, queueHold: chatQueueHoldAfter('stop') };
    if (!this.state.isGenerating) {
      // Settle the visible reply before native stop callbacks can finalize it as a normal completion.
      this.keepShownPartialOrClear();
      // Stop generation on every engine through the registry — no engine enumeration leaked into the caller.
      await stopAllTextEngines();
      const provider = this.getCurrentProvider();
      if (provider) provider.stopGeneration().catch(() => { });
      if (this.currentRemoteAbortController) {
        this.currentRemoteAbortController.abort();
        this.currentRemoteAbortController = null;
      }
      return '';
    }

    this.forceFlushTokens();

    const { startTime } = this.state;
    const generationTime = startTime ? Date.now() - startTime : undefined;
    // Capture the return value BEFORE resetState clears it (prefer the shown text; fall back to state).
    const partialContent = useChatStore.getState().streamingMessage || this.state.streamingContent;

    // Keep whatever is shown (based on the store, not this.state.streamingContent which LiteRT may not fill).
    const hadShownPartial = !!useChatStore.getState().streamingMessage.trim();
    this.keepShownPartialOrClear(generationTime);
    if (hadShownPartial) this.checkSharePrompt(SHARE_PROMPT_DELAY_MS, false);
    else noteTurnNotGood();

    this.resetState('stop');

    // Stop both local and remote
    if (this.isUsingRemoteProvider()) {
      // Abort the provider's XHR so the server connection is closed immediately
      const provider = this.getCurrentProvider();
      if (provider) provider.stopGeneration().catch(() => { });
      if (this.currentRemoteAbortController) {
        this.currentRemoteAbortController.abort();
        this.currentRemoteAbortController = null;
      }
      return partialContent;
    }

    // New generations wait for the engine to let go before they start.
    this.pendingStop = (engineStopped ?? Promise.resolve())
      .catch(() => {})
      .finally(() => {
        this.pendingStop = null;
      });

    return partialContent;
  }

  /** Generate a response using a remote provider */
  // eslint-disable-next-line max-params
  async generateRemoteResponse(
    conversationId: string,
    messages: Message[],
    onFirstToken?: () => void,
    contextUsage?: GenerationRequest['contextUsage'],
  ): Promise<void> {
    return generateRemoteResponseImpl(this, { conversationId, messages, onFirstToken, contextUsage });
  }

  /** Generate a response with tools using a remote provider */
  async generateRemoteWithTools(
    conversationId: string,
    messages: Message[],
    options: GenerationWithToolsRequest['options'],
  ): Promise<void> {
    return generateRemoteWithToolsImpl(this, { conversationId, messages, options });
  }

  enqueueMessage(entry: QueuedMessage): void {
    this.state = { ...this.state, queuedMessages: [...this.state.queuedMessages, entry] };
    this.notifyListeners();
    this.leaveCardsForOtherChats();
  }

  /** A card can wait for the person all day. Other chats' questions can't: the reply that waits on one goes on. */
  private leaveCardsForOtherChats(): void {
    const { conversationId, queuedMessages } = this.state;
    if (conversationId && queuedMessages.some(entry => entry.conversationId !== conversationId)) leaveSetupAsks(conversationId);
  }

  /** Questions the last launch left waiting for the first chat model (keepWaitingQuestions). */
  restoreWaiting(entries: QueuedMessage[]): void {
    this.state = { ...this.state, queuedMessages: [...entries, ...this.state.queuedMessages] };
    this.notifyListeners();
  }

  /** Send one queued message at once. The caller stops the running reply; a stop never holds this one. */
  sendQueuedNow(id: string): void {
    this.state = {
      ...this.state,
      queuedMessages: markQueuedSendNow(this.state.queuedMessages, id),
      // Choosing a message to send is the user's action a failed reply waits for.
      queueHold: this.state.queueHold === 'failure' ? undefined : this.state.queueHold,
    };
    this.notifyListeners();
  }

  /** The user releases a held queue: what is queued goes as the next turn. */
  resumeQueue(): void {
    this.state = { ...this.state, queueHold: chatQueueHoldAfter('resume') };
    this.notifyListeners();
    this.drainQueue();
  }

  removeFromQueue(id: string): void {
    this.state = { ...this.state, queuedMessages: this.state.queuedMessages.filter(m => m.id !== id) };
    this.notifyListeners();
  }

  clearQueue(): void {
    this.state = { ...this.state, queuedMessages: [], queueHold: undefined };
    this.notifyListeners();
  }

  setQueueProcessor(processor: QueueProcessor | null): void {
    this.queueProcessor = processor;
  }

  /**
   * Process queued messages now. Text generation drains its own queue on
   * completion, but image generation finishes outside this service, so the
   * image path calls this to release messages that queued behind it. No-op if a
   * text generation is currently running. `signal` says how the image ended, when it ended on its own.
   */
  drainQueue(signal?: ChatQueueSignal): void {
    if (signal) this.state = { ...this.state, queueHold: chatQueueHoldAfter(signal) };
    if (this.state.isGenerating || videoSeam.hasPending()) return;
    this.processNextInQueue();
  }

  private processNextInQueue(): void {
    const queue = this.state.queuedMessages;
    if (queue.length === 0 || !this.queueProcessor || videoSeam.hasPending()) return;
    // One turn at a time. A stopped reply settles twice (the Stop, then the native stop), and each
    // schedules a drain: the second must not start another turn while the first is still starting.
    if (this.state.isGenerating || this.sendingQueuedTurn) {
      logger.log('[QUEUE-SM] a turn is running; the queue waits for it');
      return;
    }
    if (chatQueueHeld(this.state.queueHold, queue)) {
      logger.log(`[QUEUE-SM] held (${this.state.queueHold}) with ${queue.length} queued`);
      return;
    }
    // A message sent while the first chat model downloads waits for it: sent before, it would find no model.
    if (queue.some(entry => entry.waitsForModel) && useAppStore.getState().activeModelId === null) {
      logger.log('[QUEUE-SM] waiting for the chat model to arrive');
      return;
    }
    const { batch: all, rest } = takeNextQueuedTurn(queue);
    // A send-now message is the user's answer to the Stop it caused: the rest wait behind its reply, not paused.
    const queueHold = all[0]?.now ? chatQueueHoldAfter('resume') : this.state.queueHold;
    this.state = { ...this.state, queuedMessages: rest, sendingTurn: all, queueHold };
    this.notifyListeners();
    const combined: QueuedMessage = all.length === 1 ? all[0] : {
      id: all[0].id, ids: all.map(m => m.id), conversationId: all[0].conversationId,
      text: all.map(m => m.text).join('\n\n'),
      attachments: all.flatMap(m => m.attachments || []),
      messageText: all.map(m => m.messageText).join('\n\n'),
      // If ANY coalesced send forced image mode, the combined dispatch must force image too — the
      // user's explicit force must never be dropped by the merge (mirror of the single-message carry).
      imageMode: all.some(m => m.imageMode === 'force') ? 'force' : all[0].imageMode,
      assistantEnabled: all.some(m => m.assistantEnabled),
      // The styles of the latest send: the merged turn is made once, with the choice the person made last.
      styleIds: all[all.length - 1].styleIds,
      // The newest spoken turn among them: an older one's floor was already handed on before it.
      voiceTurn: [...all].reverse().find(m => m.voiceTurn !== undefined)?.voiceTurn,
      now: false,
    };
    this.sendingQueuedTurn = true;
    this.queueProcessor(combined)
      .catch(e => { logger.error('[GenerationService] Queue processor error:', e); })
      .finally(() => {
        this.sendingQueuedTurn = false;
        this.state = { ...this.state, sendingTurn: undefined };
        this.notifyListeners();
        // The turn has settled: send what queued behind it (its own end may have found it still sending).
        if (!this.state.isGenerating) this.processNextInQueue();
      });
  }

  /** Keep this attempt's outcome and speed for the turn's `generation_finished` (read before reset). */
  private recordAnalyticsEnd(signal: ChatQueueSignal): void {
    if (!this.state.isGenerating && this.state.startTime === null) return;
    if (signal !== 'done') {
      this.analyticsEnd = { outcome: signal === 'stop' ? 'stopped' : 'failed', metrics: {} };
      return;
    }
    const meta = this.buildGenerationMeta();
    this.analyticsEnd = {
      outcome: 'done',
      metrics: {
        ttftMs: meta.timeToFirstToken,
        tokensPerSec: meta.tokensPerSecond,
        contextTokens: meta.contextPromptTokens,
      },
    };
  }

  /** `signal`: how the reply ended. A Stop or a failure holds the queue for the user. */
  private resetState(signal: ChatQueueSignal = 'done'): void {
    this.recordAnalyticsEnd(signal);
    // A failed turn: the rating ask never follows it.
    if (signal === 'error') noteTurnNotGood();
    this.state = { ...this.state, queueHold: chatQueueHoldAfter(signal) };
    const hasQueuedItems = this.state.queuedMessages.length > 0;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.tokenBuffer = '';
    this.reasoningBuffer = '';
    this.totalReasoningLength = 0;
    this.remoteTimeToFirstToken = undefined;
    this.contextUsage = undefined;
    this.updateState({
      isGenerating: false,
      isThinking: false,
      conversationId: null,
      streamingContent: '',
      startTime: null,
    });
    if (hasQueuedItems) {
      setTimeout(() => this.processNextInQueue(), 100);
    }
  }
}

export const generationService = new GenerationService();
keepWaitingQuestions(generationService, useChatStore, waitForChatsSaved);
