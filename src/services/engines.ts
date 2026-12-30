import { useAppStore, useRemoteServerStore } from '../stores';
import { configuredContextTokens } from './contextWindow';
import { llmService } from './llm';
import { liteRTService, SIDE_CONVERSATION_ID } from './litert';
import { providerRegistry } from './providers';
import { isLiteRTModel, runsInLiteRTService, type DownloadedModel, type Message } from '../types';
import { predictGgufCapabilities, type PredictedGgufCapabilities } from '../utils/ggufCapabilities';
import { parseParamCount } from '@offgrid/models';
import logger from '../utils/logger';
import { parseModelOutput } from '../utils/messageContent';

/** Every text-generation engine, defined ONCE here so callers never hardcode the concrete set. */
const TEXT_ENGINES = [liteRTService, llmService];

/** What the active text model can do, resolved once so callers never branch on the concrete engine. */
export interface EngineCapabilities {
  vision: boolean;
  audio: boolean;
  tools: boolean;
  thinking: boolean;
}

/** Runtime inputs for deriveEngineCapabilities — passed explicitly so the rule is pure/testable. */
/** A remote model's declared capabilities (single named type so callers don't index CapabilityInputs). */
export type RemoteCaps = { supportsVision?: boolean; supportsToolCalling?: boolean; supportsThinking?: boolean; thinkingLevelsOnly?: boolean } | null;

export interface CapabilityInputs {
  /** A remote (gateway) model is active — its declared capabilities win. */
  isRemote: boolean;
  remoteCaps?: RemoteCaps;
  /** The active LOCAL model's engine ('litert' | 'llama' | ...) and LiteRT capability flags. */
  engine?: string;
  liteRTVision?: boolean;
  liteRTAudio?: boolean;
  /** Whether the LiteRT engine currently has a model resident (its tools/thinking need it loaded). */
  liteRTLoaded: boolean;
  /** The llama engine's live capabilities (only meaningful when loaded). */
  llama: { loaded: boolean; vision: boolean; audio: boolean; tools: boolean; thinking: boolean };
  /** Static PREDICTION for a llama model that is selected but not loaded (models load lazily on
   *  first send). Without it the Tools/Thinking affordances were hidden for a just-selected
   *  Gemma 4 until the first send loaded it (device 2026-07-13). Loaded live caps win. */
  llamaPredicted?: PredictedGgufCapabilities;
  /** The same for a LiteRT model: its Tools and Thinking options were hidden until the first send too. */
  liteRTPredicted?: PredictedGgufCapabilities;
}

/**
 * THE single source for "what can the active text model do" — the exact rule previously
 * re-derived in useChatModelStateSync / useChatModelActions / useChatGenerationActions et al.
 * Precedence: remote (declared caps) → LiteRT (vision/audio from the model FLAG, no load needed;
 * tools/thinking predicted by family until the engine is loaded) → llama (all from the loaded engine) → none.
 * Pure and zero-IO so callers keep their own reactive inputs; adding an engine is a branch here (OCP).
 */
export function deriveEngineCapabilities(i: CapabilityInputs): EngineCapabilities {
  if (i.isRemote) {
    return {
      vision: i.remoteCaps?.supportsVision ?? false,
      tools: i.remoteCaps?.supportsToolCalling ?? false,
      thinking: !!i.remoteCaps?.supportsThinking && !i.remoteCaps?.thinkingLevelsOnly,
      audio: false, // remote audio capability is not tracked today
    };
  }
  if (runsInLiteRTService(i.engine)) {
    return {
      vision: !!i.liteRTVision, // from the model flag — shown before load (matches state-sync)
      audio: !!i.liteRTAudio,
      tools: i.liteRTLoaded || !!i.liteRTPredicted?.tools, // native tool calling once the engine is resident
      thinking: i.liteRTLoaded || !!i.liteRTPredicted?.thinking,
    };
  }
  // llama (and any future engine): the LOADED engine's template-derived capabilities are
  // authoritative; before the lazy load, fall back to the static name/mmproj PREDICTION so a
  // just-selected model shows its real affordances (unknown names predict false — no change).
  return {
    vision: i.llama.loaded ? i.llama.vision : (i.llamaPredicted?.vision ?? false),
    audio: i.llama.loaded ? i.llama.audio : false,
    tools: i.llama.loaded ? i.llama.tools : (i.llamaPredicted?.tools ?? false),
    thinking: i.llama.loaded ? i.llama.thinking : (i.llamaPredicted?.thinking ?? false),
  };
}

/**
 * Unload every text engine (an idle engine is a safe no-op). Used on a model switch so a
 * cross-engine swap (LiteRT <-> llama) can't leave the previous model resident, without the
 * caller branching on which concrete engine held it. Adding an engine is one entry above (OCP).
 */
/** Unload every text engine except `keep`: the engine about to load swaps its own model, checking
 *  the new one fits before it lets the current one go. */
export async function unloadOtherTextEngines(keep: { unloadModel: () => Promise<void> }): Promise<void> {
  for (const engine of TEXT_ENGINES) {
    if (engine === keep) continue;
    try {
      await engine.unloadModel();
    } catch (e) {
      logger.warn('[engines] text engine unload during switch failed, continuing:', e);
    }
  }
}

export async function unloadAllTextEngines(): Promise<void> {
  for (const engine of TEXT_ENGINES) {
    try {
      await engine.unloadModel();
    } catch (e) {
      logger.warn('[engines] text engine unload during switch failed, continuing:', e);
    }
  }
}

/**
 * Stop generation on every text engine. The engine SET is owned here (TEXT_ENGINES), so callers never
 * enumerate llmService/liteRTService themselves — adding an engine changes only this file (OCP). Used by the
 * defensive stop path; llama's stopCompletion and litert's stopGeneration differ at the native layer but are
 * uniform through this one call.
 */
export async function stopAllTextEngines(): Promise<void> {
  for (const engine of TEXT_ENGINES) {
    try {
      await engine.stopGeneration();
    } catch {
      /* best-effort: a stale/idle engine may reject; keep going */
    }
  }
}

/**
 * Give the active local engine an awaited conversation boundary before generation.
 * LiteRT already keys and rebuilds its native Conversation in prepareConversation();
 * llama implements this optional seam to clear its shared KV/recurrent state.
 */
export async function prepareActiveConversation(conversationId: string): Promise<void> {
  const engine = getActiveEngineService();
  await (engine as { prepareConversationBoundary?: (id: string) => Promise<void> } | null)
    ?.prepareConversationBoundary?.(conversationId);
}

/**
 * Invalidate the active engine's cached conversation state before a history rewind (regenerate/
 * edit). LiteRT keeps a native per-conversation KV cache that must be reset; llama has none.
 * Dispatched via the registry so callers don't branch on engine === 'litert'.
 */
export function invalidateActiveConversation(): void {
  const engine = getActiveEngineService();
  (engine as { invalidateConversation?: () => void } | null)?.invalidateConversation?.();
}

const TINY_MODEL_MAX_BILLION_PARAMS = 1.5;

/** The loaded local model has about 1.5B parameters or fewer. False when its size is not known. */
export function isTinyLocalModelLoaded(): boolean {
  const path = liteRTService.isModelLoaded() ? liteRTService.getLoadedModelPath() : llmService.getLoadedModelPath();
  // The engine's own count first: a file name need not carry one (MiniCPM-V-4_6-Q4_K_M, OGAM #366).
  const counted = liteRTService.isModelLoaded() ? null : llmService.getLoadedParamsBillions();
  const params = counted ?? parseParamCount(path?.split('/').pop() ?? '');
  return params !== null && params <= TINY_MODEL_MAX_BILLION_PARAMS;
}

/**
 * Is this LOCAL text model actually resident on its engine? The per-engine readiness predicate
 * in ONE place: the SELECTED model's file must be the one loaded on its engine (a different model
 * resident on the same engine is NOT ready). Callers pass their own model and use
 * this instead of branching on engine === 'litert' for readiness.
 */
export function isModelReady(model: { engine?: string; filePath?: string } | null | undefined): boolean {
  if (!model) return false;
  // Both engines: ready means THIS model's file is the one loaded. "Any LiteRT model loaded" kept
  // answering with the previous LiteRT model after the person picked another one.
  return runsInLiteRTService(model.engine)
    ? liteRTService.isModelLoaded() && liteRTService.getLoadedModelPath() === model.filePath
    // llama: a context that stopped answering (backend fault) is not ready — the load replaces it.
    : llmService.isContextUsable() && llmService.getLoadedModelPath() === model.filePath;
}

/**
 * Whether a LOCAL model can accept an image RIGHT NOW — record-based, so it's valid BEFORE the model
 * loads (used to gate image sends). llama needs a present projector (mmProjPath); LiteRT carries vision in
 * the bundle (the liteRTVision flag). A missing/absent projector means the native completion would throw
 * "Multimodal support not enabled" — so the send must be blocked here, not sent and crashed (device 2026-07-14).
 * A LiteRT model whose engine came up text-only (a TPU load that dropped its vision executor) would have
 * native discard the image silently, so it is refused here too — once, for every generation path.
 */
export function localModelAcceptsImages(model: DownloadedModel | null | undefined): boolean {
  if (!model) return false;
  return isLiteRTModel(model) ? liteRTAcceptsImages(model) : !!model.mmProjPath;
}

function liteRTAcceptsImages(model: { liteRTVision?: boolean; filePath: string }): boolean {
  return !!model.liteRTVision && !liteRTService.loadedTextOnly(model.filePath);
}

/**
 * A user-facing notice when a just-loaded LOCAL text model silently downgraded its backend
 * (GPU selected, 0 layers offloaded — the device-reported "Backend=GPU but meta says CPU" class).
 * Engine-dispatched here so callers never branch: LiteRT reports its backend through its own
 * load result, so only the llama engine carries this verdict. Null = nothing to report.
 */
export function backendFallbackNotice(model: { engine?: string } | null | undefined): string | null {
  if (!model || runsInLiteRTService(model.engine)) return null;
  return llmService.getBackendFallbackNotice();
}

/** The notice when a just-loaded chat model runs in low-memory mode (mapped, because a copy would
 *  not fit in free RAM). Null = loaded at full speed. */
export function lowMemoryNotice(model: { engine?: string } | null | undefined): string | null {
  if (!model || runsInLiteRTService(model.engine) || !llmService.isLowMemoryMode()) return null;
  return 'Running in low-memory mode. Close other apps for full speed.';
}

/**
 * Live capabilities of the ACTIVE text model (remote OR local), read from the running services
 * and fed through the one pure rule (deriveEngineCapabilities). The imperative counterpart to the
 * pure fn: every caller (generation routing, UI capability flags) uses THIS instead of poking
 * llmService / liteRTService directly or branching on engine === 'litert' — so a concrete engine
 * service never has to be imported into a screen (DIP). Adding a backend = extend
 * deriveEngineCapabilities, not the callers (OCP).
 * `thinking` here is CAPABILITY (does the model support it — drives the UI toggle), not "enabled
 * this turn"; the per-turn enablement lives in wantsLeadingThinkToken.
 */
export function activeTextCapabilities(i: {
  isRemote: boolean;
  remoteCaps?: RemoteCaps;
  model: DownloadedModel | null | undefined;
}): EngineCapabilities {
  const litert = i.model && isLiteRTModel(i.model) ? i.model : null;
  // The live engine speaks for THIS model only when it holds this model's file. Picking a model does
  // not load it until the next send, so another model can still be resident; reading that one's
  // capabilities hid Photo and refused images for a vision model picked while a text-only one was loaded.
  const isThisModelLoaded = !!i.model && isModelReady(i.model);
  return deriveEngineCapabilities({
    isRemote: i.isRemote,
    remoteCaps: i.remoteCaps,
    engine: i.model?.engine,
    liteRTVision: litert ? liteRTAcceptsImages(litert) : undefined,
    liteRTAudio: litert ? litert.liteRTAudio : undefined,
    liteRTLoaded: !!litert && isThisModelLoaded,
    llama: {
      loaded: i.model?.engine === 'llama' && isThisModelLoaded,
      vision: llmService.getMultimodalSupport()?.vision ?? false,
      audio: false,
      tools: llmService.supportsToolCalling(),
      thinking: llmService.supportsThinking(),
    },
    llamaPredicted: i.model?.engine === 'llama' ? predictGgufCapabilities(i.model) : undefined,
    liteRTPredicted: litert ? predictGgufCapabilities(litert) : undefined,
  });
}

/** Local-only convenience for the generation routing path (no remote); reads .tools/.vision. */
export function activeLocalTextCapabilities(model: DownloadedModel | null | undefined): EngineCapabilities {
  return activeTextCapabilities({ isRemote: false, model });
}

/** Is the native LiteRT runtime available on this device? Exposed here so UI (e.g. import-file
 *  validation) asks the engine registry instead of importing the concrete liteRTService (DIP). */
export function isLiteRTAvailable(): boolean {
  return liteRTService.isAvailable();
}

/**
 * Should a leading Gemma-4 `<|think|>` token be prepended to activate thinking for THIS turn?
 * The engine-specific detection lives here (the seam), not in the caller: LiteRT relies on the
 * turn's thinkingEnabled flag; llama introspects the loaded model (isGemma4Model + thinking on).
 * Remote never gets it. Callers pass their model + flags and never name a concrete engine.
 */
export function wantsLeadingThinkToken(
  model: DownloadedModel | null | undefined,
  opts: { isRemote: boolean },
): boolean {
  if (opts.isRemote) return false;
  // Read the thinking setting FRESH from the store here — NOT from a value threaded in by the caller.
  // The caller's copy comes from a React render snapshot (genDeps.settings) that lags by one render on a
  // resend, which made the `<|think|>` activation follow the PREVIOUS toggle state → thinking was off-by-one
  // (device 2026-07-14). Both engines now decide from the live value, so a toggle applies to the next turn.
  const thinkingEnabled = useAppStore.getState().settings.thinkingEnabled;
  return !!model && isLiteRTModel(model) && liteRTService.isModelLoaded()
    ? thinkingEnabled
    : llmService.isGemma4Model() && llmService.isThinkingEnabled();
}

/**
 * Returns the service for the currently active text engine, or null if no
 * model is loaded. Use this for operations that both engines support
 * (stopGeneration, isModelLoaded, unloadModel). For engine-specific
 * operations keep the explicit branch — it should be visible at the call site.
 */
export function getActiveEngineService(): typeof llmService | typeof liteRTService | null {
  const { downloadedModels, activeModelId } = useAppStore.getState();
  const model = downloadedModels.find(m => m.id === activeModelId);
  if (!model) return null;
  return isLiteRTModel(model) ? liteRTService : llmService;
}

/**
 * The context the loaded LiteRT engine holds, when LiteRT is the active text engine; otherwise undefined.
 * Native clamps the requested budget to free RAM, so the context setting can be far larger than this.
 */
export function activeLiteRTContextTokens(): number | undefined {
  if (isRemoteTextModelActive()) return undefined;
  if (getActiveEngineService() !== liteRTService || !liteRTService.isModelLoaded()) return undefined;
  return liteRTService.getContextUsage().max;
}

/**
 * The context window the active text model really has, in tokens: what LiteRT loaded; for a remote
 * server, what that server reports for the model (LM Studio, Ollama, llama-server); otherwise llama.cpp's
 * setting. Compaction, history, documents and tool results all budget against this one number, so a
 * 32K model on a computer is not compacted as if it were a 4K model on the phone.
 */
export function activeContextTokens(): number {
  return activeLiteRTContextTokens() ?? configuredContextTokens();
}

/**
 * Writes a compaction summary on the active local engine. llama.cpp is not loaded beside a LiteRT model,
 * so a loaded LiteRT model writes it.
 */
export function summarizeWithActiveEngine(messages: Message[], maxTokens: number): Promise<string> {
  return getActiveEngineService() === liteRTService
    ? generateStandalone(messages)
    : llmService.generateWithMaxTokens(messages, maxTokens);
}

/**
 * Is a REMOTE (gateway / OpenAI-compatible) text model the ACTIVE text engine right now?
 *
 * THE single source of truth for "route text to a remote provider" — the exact rule
 * generationService.isUsingRemoteProvider re-derived and generateStandalone used to inline.
 * A remote model is active iff: a server is selected, its provider is actually REGISTERED (not
 * just persisted from a prior session), and NO local model is loaded (a loaded local model always
 * wins). Callers depend on this predicate instead of re-checking the store + registry + llmService
 * themselves, so "is remote active" lives in ONE place (DIP/DRY). Adding a backend never touches a
 * caller's readiness check.
 */
export function isRemoteTextModelActive(): boolean {
  const { activeServerId } = useRemoteServerStore.getState();
  if (!activeServerId) return false;
  if (!providerRegistry.hasProvider(activeServerId)) return false;
  if (llmService.isModelLoaded()) return false; // a loaded local model wins over a remote server
  return true;
}

/** How to stop the one-shot request generateStandalone is running, so its caller can cancel it. */
let standaloneStop: (() => Promise<void>) | null = null;

/** Run one standalone request, remembering the engine or provider stop that ends it. */
async function trackStandalone(
  stop: () => Promise<void>,
  run: () => Promise<string>,
): Promise<string> {
  standaloneStop = stop;
  try {
    return await run();
  } finally {
    if (standaloneStop === stop) standaloneStop = null;
  }
}

/**
 * Stop the request generateStandalone is running, through the same engine or provider it runs on.
 * Its pending call then settles with whatever streamed before the stop. No-op when none is running.
 */
export async function stopStandalone(): Promise<void> {
  await standaloneStop?.();
}

/**
 * One-shot standalone text completion on the ACTIVE text engine — engine-agnostic.
 *
 * For NON-chat callers (image-prompt enhancement) that need a prompt→text completion
 * WITHOUT the chat streaming/turn/store machinery. The two engines have genuinely
 * different one-shot entry shapes — llama takes Message[] via generateResponse; LiteRT
 * runs on a throwaway native session (prepareConversation + generateRaw) so it never
 * pollutes a real chat's KV/history — so this is the SINGLE place that difference lives.
 * Callers depend on this seam, never on a concrete engine (the enhancement path used to
 * hardcode llmService, so a LiteRT text model reported "not loaded" and enhancement was
 * skipped even though the model was resident).
 *
 * Returns the answer only. Thinking is asked off, yet some models reason anyway (a `<think>` block,
 * Gemma/Qwen channels, or one cut off mid-thought); that text became a video's prompt and title.
 * A reply that was all reasoning returns '' and each caller keeps what it had. `onToken` still
 * streams the raw text, for live progress.
 */
export async function generateStandalone(
  messages: Message[],
  onToken?: (token: string) => void,
  options: { maxTokens?: number } = {},
): Promise<string> {
  return (await generateStandaloneOutput(messages, onToken, options)).answer;
}

/** generateStandalone's answer, plus the reasoning a model wrote anyway (empty when it wrote none). */
export async function generateStandaloneOutput(
  messages: Message[],
  onToken?: (token: string) => void,
  options: { maxTokens?: number } = {},
): Promise<{ answer: string; thought: string }> {
  const { answer, reasoning } = parseModelOutput(await standaloneRaw(messages, onToken, options));
  return { answer: answer.trim(), thought: (reasoning ?? '').trim() };
}

/**
 * Let the active text model carry on a reply whose start is already written: the last message is the
 * assistant's own opening, and only what the model adds after it comes back. llama builds the template's
 * prompt and appends the opening; a remote server continues a last assistant message itself. LiteRT
 * sessions take one user turn only, so there it returns '' and the caller keeps what it had.
 */
export async function continueStandalone(
  messages: Message[],
  options: { maxTokens: number },
): Promise<string> {
  const opening = messages.at(-1);
  if (opening?.role !== 'assistant' || typeof opening.content !== 'string') return '';
  if (isRemoteTextModelActive() && getActiveEngineService() !== liteRTService) {
    return standaloneRaw(messages, undefined, options);
  }
  if (getActiveEngineService() === liteRTService) return '';
  return trackStandalone(
    () => llmService.stopGeneration(),
    () => llmService.continueAfter(messages.slice(0, -1), opening.content as string, options.maxTokens),
  );
}

async function standaloneRaw(
  messages: Message[],
  onToken: ((token: string) => void) | undefined,
  options: { maxTokens?: number },
): Promise<string> {
  // Remote/gateway text model active with no local engine loaded: enhancement used to
  // fall through to the (unloaded) local llama and throw, so it was silently skipped
  // (Q8). Route the one-shot through the active provider, streaming content so the UI
  // can show live progress (B30b). Thinking OFF — enhancement is a utility rewrite.
  const { activeServerId, activeRemoteTextModelId } = useRemoteServerStore.getState();
  // A loaded LiteRT model still wins over a selected remote server (isRemoteTextModelActive only
  // rules out a loaded LLAMA model), so keep the litert guard here.
  const useRemote = isRemoteTextModelActive() && getActiveEngineService() !== liteRTService;
  if (useRemote) {
    const provider = providerRegistry.getProvider(activeServerId!)!;
    if (activeRemoteTextModelId && provider.getLoadedModelId() !== activeRemoteTextModelId) {
      await provider.loadModel(activeRemoteTextModelId);
    }
    return trackStandalone(() => provider.stopGeneration(), async () => {
      let content = '';
      let reasoning = '';
      await provider.generate(
        messages,
        { enableThinking: false, maxTokens: options.maxTokens },
        {
          onToken: (t: string) => { content += t; onToken?.(t); },
          // A server that reasons anyway streams it apart; keep it, so a caller can see the thought.
          onReasoning: (t: string) => { reasoning += t; },
          onComplete: (result) => {
            if (result?.content) content = result.content;
            if (result?.reasoningContent) reasoning = result.reasoningContent;
          },
          onError: (err) => { throw err instanceof Error ? err : new Error(String(err)); },
        },
      );
      return reasoning ? `<think>${reasoning}</think>\n${content}` : content;
    });
  }
  if (getActiveEngineService() === liteRTService) {
    const system = messages.find(m => m.role === 'system');
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    const systemPrompt = typeof system?.content === 'string' ? system.content : '';
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
    const { settings } = useAppStore.getState();
    // Its own conversation: the chat's stays prefilled for its next turn.
    return liteRTService.runSide(async () => {
      await liteRTService.prepareConversation(SIDE_CONVERSATION_ID, systemPrompt, {
        samplerConfig: { temperature: settings.liteRTTemperature, topP: settings.liteRTTopP },
        history: [],
      });
      return trackStandalone(
        () => liteRTService.stopGeneration(),
        () => liteRTService.generateRaw(userText, undefined, { onToken: (t: string) => onToken?.(t) }),
      );
    });
  }
  // llama (default engine). Stream tokens for live progress; force thinking OFF so the
  // enhanced prompt is a clean rewrite, never a leaked reasoning chain (B30/B30b).
  return trackStandalone(() => llmService.stopGeneration(), () => llmService.generateResponse(messages, {
    onStream: onToken ? (data) => { if (typeof (data as { content?: string })?.content === 'string') onToken((data as { content: string }).content); } : () => {},
    disableThinking: true,
    maxTokens: options.maxTokens,
    sideJob: true,
  }));
}
