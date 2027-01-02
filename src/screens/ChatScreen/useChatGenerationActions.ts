import { activeLocale, t } from '@offgrid/i18n';
import { skillForMessage } from '../../services/selfSetup/skillStore';
import { connectorOfferFor, offerConnectorFromMessage } from '../../services/selfSetup/selfSetupExtension';
import { modelReadiness } from '@offgrid/features';
import { isStarterPrompt } from './starterPrompts';
import { readinessAlert, toModels } from './readinessAlert';
import { NO_VIDEO_MODEL, videoSeam } from '../../bootstrap/videoSeam';
import { asksTheTime, isImageRequest, mediaStyle, needsTheWeb } from '@offgrid/models';
import { adoptDraftStyles, chatStyleId } from '../../stores/mediaStyleStore';
import type {
  MediaStyleIds,
  QueuedMessage,
} from '../../services/generationService';
/* eslint-disable max-lines -- cohesive generation-action orchestrator (send/regenerate/dispatch/route share the same GenerationDeps + session state); splitting it would scatter tightly-coupled turn logic. */
import { Dispatch, SetStateAction } from 'react';
import { AlertState, showAlert, hideAlert } from '../../components';
import { generationSession } from '../../services/generationSession';
import {
  llmService,
  intentClassifier,
  isVideoRequest,
  generationService,
  imageGenerationService,
  ImageGenerationState,
  buildToolSystemPromptHint,
  mediaPromptLine,
  contextCompactionService,
} from '../../services';
import { compactionSummaryTurns } from '../../services/contextCompaction';
import { engineWords } from '../../utils/modelLoadErrors';
import { learnRemoteContextLimit, remoteContextUnknown } from '../../services/contextWindow';
import { getToolExtensions } from '../../services/tools/extensions';
import {
  invalidateActiveConversation,
  activeLocalTextCapabilities,
  localModelAcceptsImages,
  stopAllTextEngines,
  activeContextTokens,
  isSmallLocalModelLoaded,
  isTinyLocalModelLoaded,
  summarizeWithActiveEngine,
} from '../../services/engines';
import { needsVisionRepair } from '../../services/visionRepair';
import { ensureDefaultClassifier } from '../../services/classifierProvisioning';
import { abortPreload } from '../../services/modelPreloader';
import { modelResidencyManager } from '../../services/modelResidency';
import { reportModelFailure } from '../../services/modelFailureHandler';
import { useModelFailureStore } from '../../stores/modelFailureStore';
import { remoteToolCapabilityIssue } from '../../services/toolCapabilityPreflight';
import {
  useChatStore,
  useProjectStore,
  useRemoteServerStore,
  useAppStore,
} from '../../stores';
import { callHook, HOOKS } from '../../bootstrap/hookRegistry';
import { voiceSession } from '../../services/voiceSession';
import {
  DocumentCitation,
  Message,
  MediaAttachment,
  Project,
  DownloadedModel,
  RemoteModel,
  CacheType,
  GenerationMeta,
} from '../../types';
import logger from '../../utils/logger';
import type { ArrivingChatModel } from '../../services/arrivingChatModel';
import {
  featureUsed,
  messageBlocked,
  messageSent,
  track,
} from '../../services/analytics/analytics';
import {
  deleteChatImages,
  imagesNotDeletedAlert,
} from '../../services/chatImageCleanup';
import { ModelReadyOutcome, ensureReadyOrAlert } from './modelReadiness';
import {
  describeTurnStatus,
  FULL_SENTENCES_INSTRUCTION,
  isCitationsOnly,
} from '@offgrid/rag/documents';
import {
  prepareTurnDocuments,
  turnSources,
  type TurnDocuments,
} from '../../services/documents/chatTurn';
import { useDocumentTurnStatusStore } from '../../services/documents/progressStore';
import { modelHistory, shownMessages } from '../../utils/chatThread';
import {
  hasSearchableKnowledge,
  toolsForTurn,
} from '../../services/documents/searchableKnowledge';
import {
  promptForModel,
  resolveSystemPrompt,
  withReplyLanguage,
} from '../../utils/systemPrompt';
import { useLocaleStore } from '../../stores/localeStore';
import {
  cancelNextMessageSuggestion,
  suggestNextMessage,
} from '../../services/nextMessageSuggestion';
import { useNextMessageStore } from '../../stores/nextMessageStore';
import { isFeatureOn } from '../../hooks/useFeatureSwitch';
type SetState<T> = Dispatch<SetStateAction<T>>;
const FALLBACK_RECENT_MESSAGE_COUNT = 2;

export type GenerationDeps = {
  activeModelId: string | null;
  activeModel: DownloadedModel | null | undefined;
  activeModelInfo?: {
    isRemote: boolean;
    model: DownloadedModel | RemoteModel | null;
    modelId: string | null;
    modelName: string;
  };
  hasActiveModel?: boolean;
  hasTextModel?: boolean;
  /** Same tool gate the UI shows; when false the Tools badge reads "N/A" and the picker is locked, so generation must not inject tools either. */
  supportsToolCalling?: boolean;
  activeConversationId: string | null | undefined;
  activeConversation: any;
  activeProject: any;
  activeImageModel: any;
  imageModelLoaded: boolean;
  isStreaming: boolean;
  isGeneratingImage: boolean;
  imageGenState: ImageGenerationState;
  settings: {
    showGenerationDetails: boolean;
    imageGenerationMode: string;
    autoDetectMethod: string;
    classifierModelId?: string | null;
    systemPrompt?: string;
    imageSteps?: number;
    imageGuidanceScale?: number;
    enabledTools?: string[];
    cacheType?: CacheType;
    thinkingEnabled?: boolean;
  };
  downloadedModels: DownloadedModel[];
  setAlertState: SetState<AlertState>;
  setIsClassifying: SetState<boolean>;
  setAppImageGenerationStatus: (v: string | null) => void;
  setAppIsGeneratingImage: (v: boolean) => void;
  addMessage: (convId: string, msg: any) => void;
  clearStreamingMessage: () => void;
  deleteConversation: (convId: string) => void;
  setActiveConversation: (convId: string | null) => void;
  removeImagesByConversationId: (convId: string) => string[];
  navigation: any;
  setShowSettingsPanel?: SetState<boolean>;
  ensureModelLoaded: () => Promise<ModelReadyOutcome>;
  /** Loads the last-selected text model for a chat request that has none; opens
   *  the model selector and returns false when no text model was ever chosen. */
  ensureTextModelForChat: () => Promise<boolean>;
  /** Stash a message to replay after the user picks a text model. */
  setPendingMessage?: (text: string, attachments?: MediaAttachment[]) => void;
  /** The chat's deps after its next render. A turn resumed after a load reads these: the load changed
   *  the model (a smaller one taken in place of a refused one, or the selection set on load), and the
   *  deps the turn started with, or the last render's, can name the old one. */
  nextRender?: () => Promise<GenerationDeps>;
  /** The first chat model while it downloads, with none chosen: a chat message waits for it. */
  arrivingTextModel?: ArrivingChatModel | null;
  /** Stamp the modality on an EXISTING user message (resend); a new send carries it on addMessage. */
  updateMessageTurnKind?: (
    conversationId: string,
    messageId: string,
    kind: TurnKind,
  ) => void;
  createConversation: (
    modelId: string,
    title?: string,
    projectId?: string,
  ) => string;
  pendingProjectId?: string;
};
function applyCompactionPrefix(
  conversation: any,
  systemPrompt: string,
  messages: Message[],
): { prefix: Message[]; filtered: Message[] } {
  const prefix: Message[] = [
    { id: 'system', role: 'system', content: systemPrompt, timestamp: 0 },
  ];
  let filtered = messages;
  if (
    conversation?.compactionSummary &&
    conversation?.compactionCutoffMessageId
  ) {
    prefix.push(...compactionSummaryTurns(conversation.compactionSummary));
    const cutoffIdx = messages.findIndex(
      m => m.id === conversation.compactionCutoffMessageId,
    );
    if (cutoffIdx !== -1) filtered = messages.slice(cutoffIdx + 1);
  }
  return { prefix, filtered };
}
/**
 * The SINGLE vision gate for any turn that carries an image — used by BOTH the send and the resend paths so
 * they behave identically. Returns true (and shows a repair-aware alert) when the image can't go to the
 * active model because it can't do vision, so neither path reaches the native completion with an image and
 * crashes with "Multimodal support not enabled" (device 2026-07-14).
 */
function blockedImageForNonVisionModel(
  deps: GenerationDeps,
  attachments?: MediaAttachment[],
): boolean {
  if (!attachments?.some(a => a.type === 'image')) return false;
  if (
    deps.activeModelInfo?.isRemote ||
    localModelAcceptsImages(deps.activeModel)
  )
    return false;
  if (needsVisionRepair(deps.activeModel)) {
    deps.setAlertState(
      showAlert(
        t('Vision File Missing'),
        t(
          'This model supports vision, but its vision file has not been installed.\n\nOpen Downloads and tap the wrench next to the model to download it.',
        ),
      ),
    );
    return true;
  }
  // Same line and step as the composer: the picture needs a model that can see.
  deps.setAlertState(
    readinessAlert(
      modelReadiness({ need: 'vision', ready: false }),
      deps.navigation,
    ),
  );
  return true;
}
const CHAT_TOO_LONG = 'This chat is too long for the model. Start a new chat, or send a shorter message.';

/** The model said the request did not fit its context window. */
function isContextOverflowError(error: unknown): boolean {
  const msg = engineWords(error);
  return (
    contextCompactionService.isContextFullError(error) ||
    msg.includes('too long') ||
    msg.includes('Exceeding the maximum number of tokens') ||
    msg.includes('Input token ids')
  );
}

/** The answer's [S#] tags resolve against the passages it was given: keep them on the reply. */
function attachDocumentSources(
  conversationId: string,
  sources: DocumentCitation[],
): void {
  if (!sources.length) return;
  useChatStore.setState(state => ({
    conversations: state.conversations.map(conversation => {
      if (conversation.id !== conversationId) return conversation;
      const lastIndex = conversation.messages
        .map(message => message.role)
        .lastIndexOf('assistant');
      if (lastIndex < 0) return conversation;
      return {
        ...conversation,
        messages: conversation.messages.map((message, index) =>
          index === lastIndex
            ? { ...message, documentSources: sources }
            : message,
        ),
      };
    }),
  }));
}

function buildMessagesForContext(
  conversationId: string,
  messageText: string,
  systemPrompt: string,
): Message[] {
  const conversation = useChatStore
    .getState()
    .conversations.find(c => c.id === conversationId);
  // The shown thread: each turn's chosen version, never the versions beside it.
  const { prefix, filtered: shown } = applyCompactionPrefix(
    conversation,
    systemPrompt,
    shownMessages(conversation?.messages || []),
  );
  // After the cut-off: it may name a made clip's own reply, which the model's history leaves out.
  const filtered = modelHistory(shown);
  const lastMsg = filtered.at(-1);
  const userMessageForContext = (
    lastMsg?.role === 'user' ? { ...lastMsg, content: messageText } : lastMsg
  ) as Message;
  return [...prefix, ...filtered.slice(0, -1), userMessageForContext];
}
/** The modality of a turn. Resolved ONCE from user intent when the turn is created, recorded on
 *  the turn's record, and READ on resend/edit so the same pipeline runs again (deterministic) —
 *  never re-classified from current settings. STT/TTS join this union as the pipeline grows. */
export type TurnKind = 'text' | 'image' | 'video';

/** Did this assistant reply produce an image? An image turn's final assistant message carries an
 *  image attachment (imageGenerationService), so that message IS the owning record of the turn's
 *  modality. Read it instead of re-deriving from the prompt + current settings. */
function messageHasImageOutput(message: Message | undefined | null): boolean {
  return !!message?.attachments?.some(a => a.type === 'image');
}

/** The recorded kind of the turn whose USER message is userMessageId.
 *
 *  The DISPATCHED modality, stamped on the user message by the router, is the record and wins: it
 *  states what the turn IS, and no later event can rewrite it. Inferring from the replies instead
 *  made the record a function of what survived — cancel an image generation mid-run and the turn
 *  keeps only its "Enhanced prompt" reply with no image, so the next resend replayed it as TEXT and
 *  never re-drew (device-confirmed on Android and iOS).
 *
 *  Turns recorded before the stamp existed have no field, so they still fall back to the reply scan:
 *  ANY reply carrying an image makes it an image turn. That scan covers EVERY reply in the turn (an
 *  image turn emits the "Enhanced prompt" reply BEFORE the image-result reply, so checking only the
 *  first one misclassified it — also device-confirmed).
 *
 *  undefined when the turn has no stamp and no reply yet / the message is unknown → caller classifies. */
export function recordedTurnKind(
  messages: Message[],
  userMessageId: string,
): TurnKind | undefined {
  const idx = messages.findIndex(m => m.id === userMessageId);
  if (idx === -1) return undefined;
  const stamped = messages[idx].turnKind;
  if (stamped) return stamped;
  let sawReply = false;
  for (let i = idx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') break; // next turn begins — stop scanning
    if (m.role !== 'assistant') continue;
    sawReply = true;
    if (m.attachments?.some(a => a.type === 'video')) return 'video';
    if (messageHasImageOutput(m)) return 'image';
  }
  return sawReply ? 'text' : undefined;
}

/** THE single modality decision for a turn — the seam send AND resend both go through, so the two
 *  can never disagree (the resend-misroute bug was two decision sites with different inputs). A REPLAY
 *  passes the turn's recorded kind and it wins verbatim (deterministic, no classify); a NEW turn has
 *  none, so the route rule (force / manual / classifier) decides. Adding a modality (stt/tts) extends
 *  this one function, not each call site (OCP). */
async function resolveTurnKind(
  deps: Parameters<typeof shouldRouteToImageGenerationFn>[0],
  input: {
    text: string;
    recordedKind?: TurnKind;
    forceVideoMode?: boolean;
    forceImageMode?: boolean;
    imageEnabled?: boolean;
  },
): Promise<TurnKind> {
  // Images or Video switched off in Settings › Features: that kind of turn is answered in text.
  const imagesOn = isFeatureOn('images');
  const videoOn = isFeatureOn('video');
  if (input.recordedKind === 'image' && !imagesOn) return 'text';
  if (input.recordedKind === 'video' && !videoOn) return 'text';
  if (input.recordedKind) return input.recordedKind; // replay: the recorded fact wins
  if (input.forceVideoMode && videoOn) return 'video';
  if (input.imageEnabled === false) return 'text'; // image route explicitly disabled for this turn
  // "Create a video of…" makes a video in auto mode, as "draw a…" makes an image. Checked before the
  // image rule, which would read "make a video of a sunset scene" as a picture. Manual mode leaves it
  // to the video toggle, and free builds (no video) fall through to the image/text rule.
  if (
    deps.settings.imageGenerationMode !== 'manual' &&
    videoOn &&
    videoSeam.available() &&
    isVideoRequest(input.text)
  ) {
    logger.log('[ROUTE-SM] → video: the message asks for a video');
    return 'video';
  }
  if (!imagesOn) return 'text';
  return (await shouldRouteToImageGenerationFn(
    deps,
    input.text,
    input.forceImageMode,
  ))
    ? 'image'
    : 'text';
}

async function shouldRouteToImageGenerationFn(
  deps: Pick<
    GenerationDeps,
    | 'isGeneratingImage'
    | 'settings'
    | 'activeImageModel'
    | 'downloadedModels'
    | 'setIsClassifying'
    | 'setAppImageGenerationStatus'
    | 'setAppIsGeneratingImage'
    | 'hasTextModel'
  >,
  text: string,
  forceImageMode?: boolean,
): Promise<boolean> {
  // [ROUTE-SM] permanent trace: every branch of the image-vs-text decision is logged
  // so "why didn't 'draw a dog' make an image?" is answerable from the logs (esp. the
  // voice path), never a guess.
  logger.log(
    `[ROUTE-SM] route? text=${text.length}ch force=${
      forceImageMode ?? false
    } mode=${
      deps.settings.imageGenerationMode
    } hasImageModel=${!!deps.activeImageModel} hasTextModel=${
      deps.hasTextModel
    } autoDetect=${deps.settings.autoDetectMethod}`,
  );
  if (deps.isGeneratingImage) {
    logger.log('[ROUTE-SM] → false: already generating an image');
    return false;
  }
  if (deps.settings.imageGenerationMode === 'manual') {
    logger.log(
      `[ROUTE-SM] → ${forceImageMode === true}: manual mode (only on force)`,
    );
    return forceImageMode === true;
  }
  if (forceImageMode) {
    logger.log('[ROUTE-SM] → true: forced');
    return true;
  }
  // Auto mode with no image model selected: there is nothing to route an image to
  // (dispatch requires activeImageModel), so skip the classifier entirely. Running it
  // here only adds latency on the send hot path and leaves a stale "Analyzing…" status.
  if (!deps.activeImageModel) {
    logger.log('[ROUTE-SM] → false: no image model selected');
    return false;
  }
  // Route on whether an image model is SELECTED (downloaded), not whether it's
  // currently resident — the pipeline loads it on demand. (Checked + logged above.)
  // No text model (image-only): SMOL classifier decides text vs image, else heuristics; chat returns false.
  if (deps.hasTextModel === false) {
    const classifierModel = deps.settings.classifierModelId
      ? deps.downloadedModels.find(
          m => m.id === deps.settings.classifierModelId,
        )
      : null;
    if (!classifierModel) {
      // No classifier yet: provision SmolLM2 in the background for next time,
      // and use fast heuristics for this turn.
      ensureDefaultClassifier().catch(() => {});
      const intent = await intentClassifier.classifyIntent(text, {
        useLLM: false,
      });
      logger.log(
        `[ROUTE-SM] → ${
          intent === 'image'
        }: no-text-model heuristic intent=${intent}`,
      );
      return intent === 'image';
    }
    deps.setIsClassifying(true);
    try {
      const intent = await intentClassifier.classifyIntent(text, {
        useLLM: true,
        classifierModel,
        currentModelPath: llmService.getLoadedModelPath(),
      });
      logger.log(
        `[ROUTE-SM] → ${
          intent === 'image'
        }: no-text-model SMOL classifier intent=${intent}`,
      );
      return intent === 'image';
    } finally {
      deps.setIsClassifying(false);
    }
  }
  try {
    const useLLM = deps.settings.autoDetectMethod === 'llm';
    const classifierModel = deps.settings.classifierModelId
      ? deps.downloadedModels.find(
          m => m.id === deps.settings.classifierModelId,
        )
      : null;
    if (useLLM) deps.setIsClassifying(true);
    const intent = await intentClassifier.classifyIntent(text, {
      useLLM,
      classifierModel,
      currentModelPath: llmService.getLoadedModelPath(),
      onStatusChange: useLLM ? deps.setAppImageGenerationStatus : undefined,
    });
    deps.setIsClassifying(false);
    logger.log(
      `[ROUTE-SM] → ${
        intent === 'image'
      }: classifier intent=${intent} (useLLM=${useLLM})`,
    );
    if (intent !== 'image' && useLLM) {
      deps.setAppImageGenerationStatus(null);
      deps.setAppIsGeneratingImage(false);
    }
    return intent === 'image';
  } catch {
    deps.setIsClassifying(false);
    deps.setAppImageGenerationStatus(null);
    deps.setAppIsGeneratingImage(false);
    logger.log('[ROUTE-SM] → false: classifier threw');
    return false;
  }
}
export type ImageGenCall = {
  prompt: string;
  conversationId: string;
  /** The turn's style: its words go after the prompt, and the user message records it. */
  styleId?: string;
  skipUserMessage?: boolean;
  attachments?: MediaAttachment[]; // kept on the user message (e.g. a voice note)
};
export async function handleImageGenerationFn(
  deps: Pick<
    GenerationDeps,
    | 'activeImageModel'
    | 'settings'
    | 'imageGenState'
    | 'setAlertState'
    | 'addMessage'
  >,
  call: ImageGenCall,
): Promise<void> {
  const {
    prompt,
    conversationId,
    skipUserMessage = false,
    attachments,
    styleId,
  } = call;
  if (!deps.activeImageModel) {
    deps.setAlertState(showAlert('Error', 'No image model loaded.'));
    return;
  }
  // Keep attachments (e.g. a voice note) so the user message renders as a voice note.
  // turnKind stamps the turn as an image turn AT DISPATCH, so a resend re-draws even when this run
  // is cancelled before it can produce the image that used to be the only evidence of the modality.
  if (!skipUserMessage) {
    deps.addMessage(conversationId, {
      role: 'user',
      content: prompt,
      attachments,
      turnKind: 'image',
      ...(styleId ? { mediaStyleId: styleId } : {}),
    });
  }
  // Do NOT thread steps/guidanceScale from deps.settings — that is a React render snapshot, one
  // change stale (the off-by-one the user hit: change steps → next gen still used the old value).
  // The service reads imageSteps/imageGuidanceScale FRESH from useAppStore.getState() at gen time,
  // exactly as it already does for width/height (which is why size applied immediately and these
  // didn't). Passing nothing here makes all four tunables read from the one fresh source.
  const image = await imageGenerationService.generateImage({
    prompt,
    styleWords: mediaStyle('image', styleId)?.words,
    conversationId,
    previewInterval: 2,
  });
  // Image gen finishes outside generationService — release any queued messages. A drawn image is a
  // finished reply; a stopped or failed one leaves the queue as the Stop or the failure set it.
  generationService.drainQueue(image ? 'done' : undefined);
}
export type StartGenerationCall = {
  setDebugInfo: SetState<any>;
  targetConversationId: string;
  messageText: string;
  assistantEnabled?: boolean;
};
/**
 * The context use a reply starts with. An estimate from the text alone: this runs between the send tap
 * and the model, so it never calls the engine (counting the whole prompt here cost most of a second on a
 * phone, before the engine counted it again). The engine's exact count replaces it when the reply ends.
 * A prompt too long for the window is the engine's to report (compaction and the retry below), and it
 * drops stale cache itself, so nothing is cleared here: a clear made every send re-read the whole chat.
 */
function startingContextUsage(
  messages: Message[],
): Pick<
  GenerationMeta,
  'contextPromptTokens' | 'contextWindowTokens' | 'contextEstimate'
> {
  const contextWindowTokens = activeContextTokens();
  return {
    contextPromptTokens: Math.ceil(
      JSON.stringify(messages.map(m => ({ role: m.role, content: m.content })))
        .length / 4,
    ),
    ...(contextWindowTokens > 0 ? { contextWindowTokens } : {}),
    contextEstimate: true,
  };
}
/** Compact before the prompt budget is full; keep the context-full retry as a fallback. */
async function generateWithCompactionRetry(
  opts: {
    id: string;
    prompt: string;
    messages: Message[];
    setDebugInfo?: SetState<any>;
    assistantEnabled?: boolean;
  },
  enabledTools: string[],
  projectId?: string,
): Promise<boolean> {
  const { setDebugInfo } = opts;
  const extCount = getToolExtensions().reduce(
    (n, e) => n + e.enabledToolCount(),
    0,
  );
  logger.log(
    `[GEN-SM] generateWithCompactionRetry conv=${opts.id} msgs=${
      opts.messages.length
    } tools=${enabledTools.length} ext=${extCount} assistant=${
      opts.assistantEnabled === true
    }`,
  );
  const capabilityIssue = remoteToolCapabilityIssue(
    enabledTools.length + extCount,
  );
  if (capabilityIssue) throw new Error(capabilityIssue);
  const gen = async (msgs: Message[]) => {
    // Kept for the debug sheet, which has the engine count it only when the sheet is opened.
    setDebugInfo?.(
      useRemoteServerStore.getState().activeServerId
        ? null
        : { systemPrompt: opts.prompt, messages: msgs },
    );
    const contextUsage = setDebugInfo ? startingContextUsage(msgs) : undefined;
    return enabledTools.length > 0 || extCount > 0
      ? generationService.generateWithTools(opts.id, msgs, {
          enabledToolIds: enabledTools,
          projectId,
          contextUsage,
          assistantEnabled: opts.assistantEnabled,
        })
      : generationService.generateResponse(
          opts.id,
          msgs,
          undefined,
          contextUsage,
        );
  };
  const contextWindowTokens = activeContextTokens();
  const estimatedPromptTokens = Math.ceil(
    JSON.stringify(
      opts.messages.map(m => ({ role: m.role, content: m.content })),
    ).length / 4,
  );
  let messagesForFirstAttempt = opts.messages;
  // A server that did not say how much its model holds is not held to this phone's setting: it says so
  // itself when a chat does not fit, and the retry below fits the chat to that.
  if (
    !remoteContextUnknown() &&
    estimatedPromptTokens >= contextWindowTokens * 0.8 &&
    opts.messages.filter(m => m.role !== 'system').length > 1
  ) {
    const conversation = useChatStore
      .getState()
      .conversations.find(c => c.id === opts.id);
    messagesForFirstAttempt = await contextCompactionService
      .compact({
        conversationId: opts.id,
        systemPrompt: opts.prompt,
        allMessages: opts.messages,
        previousSummary: conversation?.compactionSummary,
        contextLength: contextWindowTokens,
        summarize: summarizeWithActiveEngine,
      })
      .catch(() => opts.messages);
    if (!generationSession.isGeneratingFor(opts.id)) return true;
  }
  let turnInterrupted = false; // PER-TURN stop truth from the loop outcome (returned to the caller)
  try {
    const outcome = await gen(messagesForFirstAttempt);
    turnInterrupted = !!(outcome as { interrupted?: boolean } | void)
      ?.interrupted;
  } catch (error: any) {
    if (!contextCompactionService.isContextFullError(error)) throw error;
    const learnedLimit = learnRemoteContextLimit(error);
    // Engine-level stop across EVERY engine (registry, OCP) - not llmService, which is llama only, so a
    // LiteRT turn used to compact while its native generation was still running. Deliberately NOT
    // generationService.stopGeneration(): this is mid-turn, and the owner's stop persists the partial and
    // resets state, which would end the turn the retry below is about to continue.
    await stopAllTextEngines().catch(() => {});
    const conversation = useChatStore
      .getState()
      .conversations.find(c => c.id === opts.id);
    const previousSummary = conversation?.compactionSummary;
    const compacted = await contextCompactionService
      .compact({
        conversationId: opts.id,
        systemPrompt: opts.prompt,
        allMessages: messagesForFirstAttempt,
        previousSummary,
        contextLength: learnedLimit ?? contextWindowTokens,
        summarize: summarizeWithActiveEngine,
      })
      .catch(async () => {
        await llmService.clearKVCache(true).catch(() => {});
        const recent = messagesForFirstAttempt
          .filter(m => m.role !== 'system')
          .slice(-FALLBACK_RECENT_MESSAGE_COUNT);
        return [
          {
            id: 'system',
            role: 'system',
            content: opts.prompt,
            timestamp: 0,
          } as Message,
          ...recent,
        ];
      });
    // Stop/Eject can arrive while the summary is running. Do not start a new
    // completion after the owner has cancelled this turn.
    if (generationService.wasAborted()) return true;
    const retryOutcome = await gen(compacted);
    turnInterrupted = !!(retryOutcome as { interrupted?: boolean } | void)
      ?.interrupted;
  }
  return turnInterrupted;
}
/**
 * Run a text turn with its documents: the project's knowledge base and every document in the chat,
 * rebuilt for this question (whole when it fits the time this phone takes to read it, otherwise
 * ranked passages per file). The status line says what the turn is doing until the model starts.
 * Token estimates can run short of the real tokenizer, so a prompt that does not fit is retried once
 * with less document text. A reply that is only [S#] tags (a small model can answer "[S1], [S3]")
 * says nothing, and left in the chat the next answer copies it: it is dropped and asked once more,
 * in sentences. Send and resend both run through here, so both answer from the same documents and
 * both keep their [S#] links.
 */
async function generateWithTurnDocuments(opts: {
  conversationId: string;
  projectId?: string;
  question: string;
  systemPrompt: string;
  isRemote: boolean;
  /** The model can search the project's knowledge base this turn, so none of it is preloaded. */
  knowledgeSearch: boolean;
  generate: (documents: TurnDocuments | null) => Promise<boolean>;
}): Promise<boolean> {
  const status = useDocumentTurnStatusStore.getState();
  const run = async (
    documentScale?: number,
    instruction?: string,
  ): Promise<boolean> => {
    let documents: TurnDocuments | null;
    try {
      documents = await prepareTurnDocuments({
        conversationId: opts.conversationId,
        ...(opts.projectId ? { projectId: opts.projectId } : {}),
        question: opts.question,
        systemPrompt: opts.systemPrompt,
        contextLength: activeContextTokens(),
        isRemote: opts.isRemote,
        knowledgeSearch: opts.knowledgeSearch,
        ...(documentScale ? { documentScale } : {}),
        onStatus: turnStatus =>
          status.set(opts.conversationId, describeTurnStatus(turnStatus)),
      });
    } catch (error) {
      logger.warn('[ChatGen] Documents unavailable for this turn:', error);
      documents = null;
    } finally {
      status.set(opts.conversationId, null);
    }
    if (instruction)
      documents = {
        stable: documents?.stable ?? '',
        turn: documents?.turn ? `${documents.turn}\n\n${instruction}` : instruction,
        sources: documents?.sources ?? [],
      };
    return opts.generate(documents);
  };
  let stopped: boolean;
  try {
    stopped = await run();
  } catch (error) {
    if (
      !turnSources(opts.conversationId).length ||
      !isContextOverflowError(error)
    )
      throw error;
    stopped = await run(0.75);
  }
  const reply = useChatStore
    .getState()
    .conversations.find(c => c.id === opts.conversationId)
    ?.messages.at(-1);
  if (
    !stopped &&
    !generationService.wasAborted() &&
    reply?.role === 'assistant' &&
    isCitationsOnly(reply.content)
  ) {
    logger.warn('[ChatGen] Reply was only source tags; asking once more');
    useChatStore.getState().deleteMessage(opts.conversationId, reply.id);
    stopped = await run(undefined, FULL_SENTENCES_INSTRUCTION);
  }
  attachDocumentSources(opts.conversationId, turnSources(opts.conversationId));
  return stopped;
}
function resolveToolsAndPrompt(
  deps: GenerationDeps,
  conversation: any,
  messageText: string,
): { enabledTools: string[]; rawPrompt: string; localToolSupport: boolean; canUseTools: boolean } {
  const project = conversation?.projectId
    ? useProjectStore.getState().getProject(conversation.projectId)
    : null;
  const { activeServerId, activeRemoteTextModelId } =
    useRemoteServerStore.getState();
  // Native tool-calling of the ACTIVE LOCAL engine (llama Jinja support / LiteRT loaded), resolved
  // by the engine registry — no engine === 'litert' branch here (OCP: add a backend in engines.ts).
  const localToolSupport = activeLocalTextCapabilities(deps.activeModel).tools;
  // A local model answers for itself, now that it is loaded. deps.supportsToolCalling was read when Send
  // was tapped: for the message that loads the model it is only a guess from the model's name.
  const canUseTools = activeServerId && activeRemoteTextModelId
    ? deps.supportsToolCalling !== false
    : localToolSupport;

  // SINGLE source of truth for the turn's tools: ONLY what the user toggled (settings.enabledTools).
  // No auto-injection — a project no longer silently adds search_knowledge_base. (toolsForQuestion has the one
  // exception: a question for the time brings the clock.) This keeps the tools
  // SENT identical to the tools the quick-settings count SHOWS (both read settings.enabledTools), so
  // the two can never drift ("0 tools" in the popover but "Tools sent in request (1)" — device 2026-07-14).
  // The user enables KB search explicitly when they want it.
  const enabledTools = canUseTools ? deps.settings.enabledTools || [] : [];

  // What the model can make this turn (pictures, clips) follows the prompt, so it never claims media
  // it cannot make nor names a control this phone lacks.
  // The reply-language line goes on when the person turned "Reply in my language" on.
  // A tiny model hears about pictures and clips only once the chat asks for one: told every time, it brings them up
  // in answers that have nothing to do with them. From then on the line stays, so the prompt doesn't come and go.
  const tiny = !activeRemoteTextModelId && isTinyLocalModelLoaded();
  const asked = [messageText, ...(conversation?.messages ?? []).filter((m: Message) => m.role === 'user').map((m: Message) => m.content)];
  const aboutMedia = !tiny || asked.some(text => isImageRequest(text) || isVideoRequest(text));
  const prompt = withReplyLanguage(
    promptForModel(resolveSystemPrompt(project?.systemPrompt, deps.settings.systemPrompt), tiny),
    activeLocale().code,
    useLocaleStore.getState().replyInLanguage,
  );
  const withMedia = aboutMedia ? `${prompt}\n\n${mediaPromptLine(enabledTools)}` : prompt;
  const rawPrompt = !canUseTools && asked.some(asksTheTime) ? `${withMedia}\n\n${NO_CLOCK}` : withMedia;
  return { enabledTools, rawPrompt, localToolSupport, canUseTools };
}
/** For a model that cannot call the clock tool, once the chat asks for the time. It made one up otherwise. */
const NO_CLOCK = 'You have no clock or calendar. Asked for the time or the date, say that you do not know it.';
const CLOCK_TOOL = 'get_current_datetime';
const WEB_TOOLS = ['web_search', 'read_url'];
/**
 * A tiny local model searches for everything it is asked, even the capital of France, so it gets the web
 * tools only once the chat has asked something that needs them. From then on they stay: a follow-up ("and
 * tomorrow?") needs them too, and a tool list that comes and goes makes the model read the chat again.
 * So does a small one: with the web tools along, LFM3 VL 2B refused to write a story 19 times in 40, and
 * without them never (2 Jan 2027).
 *
 * The app's own suggestions never need the web, on any model on this phone: "Plan a relaxed weekend" came
 * back as a list of websites after 48 s, and as a real plan in 17 s without (new-user walk, 31 Dec 2026).
 */
function webToolsWhenNeeded(tools: string[], messages: readonly Pick<Message, 'role' | 'content'>[], isRemote: boolean): string[] {
  if (isRemote) return tools;
  const asked = messages.filter(message => message.role === 'user');
  if (asked.length > 0 && asked.every(message => isStarterPrompt(message.content))) {
    logger.log('[ChatGen] only the app\'s own suggestions so far: web tools left out');
    return tools.filter(tool => !WEB_TOOLS.includes(tool));
  }
  if (!isSmallLocalModelLoaded()) return tools;
  const needed = asked.some(message => needsTheWeb(message.content) || !!skillForMessage(message.content));
  if (needed) return tools;
  logger.log('[ChatGen] small model and nothing here needs the web: web tools left out');
  return tools.filter(tool => !WEB_TOOLS.includes(tool));
}
/**
 * The tools this turn's question gets, of those the person turned on. The clock is the one that comes by itself: once
 * the chat asks for the time or the date it goes along, switched off or not, and stays for the follow-ups. Without
 * it Gemma 4 E4B made up the time 4 times in 5 (iPhone, 2 Jan 2027). Sent every time, it put the time in answers
 * nobody asked it in, so the switch stays off.
 */
function toolsForQuestion(
  tools: string[],
  messages: readonly Pick<Message, 'role' | 'content'>[],
  model: { isRemote: boolean; canUseTools: boolean },
): string[] {
  const needed = webToolsWhenNeeded(tools, messages, model.isRemote);
  if (!model.canUseTools || needed.includes(CLOCK_TOOL)) return needed;
  return messages.some(message => message.role === 'user' && asksTheTime(message.content)) ? [...needed, CLOCK_TOOL] : needed;
}
/** A message that starts with /name runs that skill: its instructions join this turn's prompt. */
function withSkill(prompt: string, messageText: string): string {
  const skill = skillForMessage(messageText);
  const withIt = skill ? `${prompt}\n\nUse the ${skill.skill.name} skill for this message:\n${skill.skill.instructions}` : prompt;
  // The app already shows the card for a connector this message asks for: the reply points at it.
  const offer = connectorOfferFor(messageText);
  return offer
    ? `${withIt}\n\nThe app is showing a card under your reply to add the ${offer.name} connector. In one short line, tell the person to tap Set it up to add it. Do not say you cannot add it.`
    : withIt;
}

export async function startGenerationFn(
  deps: GenerationDeps,
  call: StartGenerationCall,
): Promise<void> {
  // PER-TURN stop truth (from the tool loop's outcome) — never the service's shared abort flag,
  // which the NEXT turn's prepare resets (the race that mislabeled a stopped turn 'No response').
  let turnStopped = false;
  const { setDebugInfo, targetConversationId, messageText, assistantEnabled } =
    call;
  if (!deps.hasActiveModel) return;
  // A suggestion still being written gives the engine back before this turn needs it.
  const stopping = cancelNextMessageSuggestion();
  if (stopping) await stopping;
  // Pure text executor — image-vs-text routing happens upstream in dispatchGenerationFn.
  const turn = generationSession.begin(targetConversationId);
  // For remote models, skip local model loading
  if (
    !deps.activeModelInfo?.isRemote &&
    deps.activeModel &&
    !(await ensureReadyOrAlert(deps, 'startGeneration', () => {
      void (deps.nextRender?.() ?? Promise.resolve(deps)).then(d =>
        startGenerationFn(d, call),
      );
    }))
  ) {
    generationSession.end('not-ready');
    return;
  }
  // Stop pressed while the model loaded ends the turn; the reply it was waiting to start never runs.
  if (!generationSession.isCurrent(turn)) {
    logger.log('[GEN-SM] turn stopped during model load; not generating');
    return;
  }
  const conversation = useChatStore
    .getState()
    .conversations.find(c => c.id === targetConversationId);
  const { enabledTools, rawPrompt, localToolSupport, canUseTools } = resolveToolsAndPrompt(
    deps,
    conversation,
    messageText,
  );
  let basePrompt = withSkill(rawPrompt, messageText);

  // In voice/audio mode the pro audio feature augments the prompt for spoken
  // output. No-op (returns undefined) in free builds.
  basePrompt =
    callHook<string>(HOOKS.audioAugmentPrompt, basePrompt) ?? basePrompt;

  const isRemote = !!useRemoteServerStore.getState().activeRemoteTextModelId;
  // Knowledge search only when this chat or its project holds something to search.
  const activeTools = toolsForQuestion(
    toolsForTurn(enabledTools, await hasSearchableKnowledge(targetConversationId)),
    [...shownMessages(conversation?.messages ?? []), { role: 'user', content: messageText }],
    { isRemote, canUseTools },
  );
  // Text hint only when the LOCAL engine lacks native tool-calling (llama without Jinja); LiteRT
  // and remote pass tools natively, so injecting a hint would double-inject. localToolSupport is
  // the engine-registry answer — no engine === 'litert' branch here.
  const useTextHint = !isRemote && !localToolSupport && activeTools.length > 0;

  // MCP/extension hints are injected once, centrally, by augmentSystemPromptForTools
  // in the tool loop (covers every engine + tool path). Do NOT add them here too, or
  // the hint lands in the system prompt twice. Only the built-in-tools text hint is
  // added here, and only when the model lacks native Jinja tool calling.
  const systemPrompt = useTextHint
    ? `${basePrompt}${buildToolSystemPromptHint(activeTools)}`
    : basePrompt;
  try {
    // The stable part of the documents follows the system prompt; this turn's passages sit beside
    // the question.
    turnStopped = await generateWithTurnDocuments({
      conversationId: targetConversationId,
      projectId: conversation?.projectId,
      question: messageText,
      systemPrompt,
      isRemote,
      knowledgeSearch: activeTools.includes('search_knowledge_base'),
      generate: documents => {
        const promptWithDocuments = documents?.stable
          ? `${systemPrompt}\n\n${documents.stable}`
          : systemPrompt;
        return generateWithCompactionRetry(
          {
            id: targetConversationId,
            prompt: promptWithDocuments,
            messages: buildMessagesForContext(
              targetConversationId,
              documents?.turn
                ? `${documents.turn}\n\n${messageText}`
                : messageText,
              promptWithDocuments,
            ),
            setDebugInfo,
            assistantEnabled,
          },
          activeTools,
          conversation?.projectId,
        );
      },
    });
  } catch (error: any) {
    const msg =
      error?.message || error?.toString?.() || 'Failed to generate response';
    logger.error('[ChatGen] Generation failed:', msg, error);
    const isContextOverflow = isContextOverflowError(error);
    if (isContextOverflow) {
      deps.setAlertState({
        ...showAlert(
          'This chat is too long',
          CHAT_TOO_LONG,
          [
            {
              text: 'Settings',
              onPress: () => {
                deps.setAlertState({
                  visible: false,
                  title: '',
                  message: '',
                  buttons: [],
                });
                // The alert is a native modal; wait for its 200ms close animation
                // before presenting the in-chat settings sheet on iOS.
                setTimeout(() => deps.setShowSettingsPanel?.(true), 300);
              },
            },
            {
              text: 'New chat',
              onPress: () => {
                deps.setAlertState({
                  visible: false,
                  title: '',
                  message: '',
                  buttons: [],
                });
                const modelId = deps.activeModelInfo?.modelId;
                if (modelId) {
                  // Inherit the current chat's project so the context-full continuation
                  // stays filed under the same project (Q11: it was created unfiled).
                  const newId = deps.createConversation(
                    modelId,
                    undefined,
                    conversation?.projectId,
                  );
                  deps.setActiveConversation(newId);
                }
              },
            },
          ],
        ),
        prominentMessage: true,
      });
    } else {
      // A runtime engine failure (e.g. LiteRT CPU 'Status Code: 13 Failed to invoke the
      // compiled model', B23) must not vanish into an ephemeral alert, leaving the user
      // staring at their own message. Surface the exact error durably inline as an
      // assistant message on the turn, AND keep the immediate alert (generic body so the
      // detailed error text lives in ONE place — the inline message).
      deps.addMessage(targetConversationId, {
        role: 'assistant',
        content: msg,
        turnStatus: 'failed',
      });
      deps.setAlertState(
        showAlert(
          'Generation Error',
          'The model could not complete this response. The details are shown in the chat.',
        ),
      );
    }
    generationSession.end('error', turn);
    return;
  }
  // The model produced NO output (0 tokens) — finalizeStreamingMessage only appends an
  // assistant message when there's content/reasoning, so an empty turn leaves the user
  // message last. Don't strand the user staring at their message: surface a retry (this
  // happens when a model runs on an incompatible backend, e.g. a K-quant on NPU/GPU).
  const finalConv = useChatStore
    .getState()
    .conversations.find(c => c.id === targetConversationId);
  const lastMsg = finalConv?.messages[finalConv.messages.length - 1];
  // `turnInterrupted` is THIS turn's own outcome. The shared wasAborted() flag is reset by the
  // NEXT turn's prepare — a concurrent retry raced it and this stopped turn read "not aborted",
  // painting the wrong 'No response / incompatible backend' card (device 2026-07-14 00:23).
  if (
    !turnStopped &&
    !generationService.wasAborted() &&
    lastMsg?.role === 'user'
  ) {
    reportModelFailure('text', 'The model produced no output', {
      title: 'No response',
      message:
        'No answer came back. Try again, or pick another model.',
      onRetry: () => {
        void startGenerationFn(deps, call);
      },
    });
  }
  generationSession.end('done', turn);
  // A finished reply, with nothing waiting to go next, gets a suggested next message.
  if (
    !turnStopped &&
    !generationService.wasAborted() &&
    lastMsg?.role === 'assistant' &&
    lastMsg.turnStatus !== 'failed' &&
    generationService.getState().queuedMessages.length === 0
  ) {
    suggestNextMessage(targetConversationId, messageText, lastMsg);
  }
}
let _msgIdSeq = 0;
const nextMsgId = () => `${Date.now()}-${(++_msgIdSeq).toString(36)}`;

/** The outcome of the shared post-decision dispatch: either the turn is fully HANDLED here (an image was
 *  generated, or the text route bailed because no text model could be provisioned), or the caller must run
 *  its own text executor with the (possibly image-fallback-augmented) messageText. */
type ResolvedDispatch =
  | { handled: true }
  | { handled: false; messageText: string };

/**
 * THE single post-decision dispatch seam — shared by send (dispatchGenerationFn) AND resend
 * (regenerateResponseFn) so the two can never diverge once resolveTurnKind has chosen the modality.
 * Given the resolved `kind`, it applies the SAME image-model guard, text-model provisioning, and
 * image-fallback note to both paths; the only per-path variance (whether the user message already
 * exists in history, and what to do when no text model can be provisioned) is injected via `opts`.
 * The prior bug was two post-decision sites: resend fired the image pipeline UNCONDITIONALLY (no
 * activeImageModel guard) and had no text-provision path, so the same prompt behaved differently on
 * resend vs send when no image model / no text model was loaded. This is now decided in ONE place.
 */
/** The video failure card on screen now, if any (Pro reports a clip that ran and failed there). */
const videoFailureShown = () =>
  useModelFailureStore
    .getState()
    .failures.find(failure => failure.modelType === 'video');

/** A clip refused before it started: the sheet says why, and the chat keeps saying it under the question. */
function sayClipRefused(deps: Pick<GenerationDeps, 'setAlertState' | 'navigation'>, conversationId: string, error: unknown): void {
  const title = 'Could not make the video';
  const message = error instanceof Error ? error.message : String(error);
  const action = (error as { code?: string } | null)?.code === NO_VIDEO_MODEL ? toModels('video', deps.navigation) : undefined;
  reportModelFailure('video', error, { conversationId, title, message, action });
  deps.setAlertState(showAlert(title, message, action && [
    { text: 'Cancel', style: 'cancel' },
    { text: action.label, style: 'primary', onPress: action.onPress },
  ]));
}

async function dispatchResolvedTurn(
  deps: GenerationDeps,
  kind: TurnKind,
  opts: {
    /** The user text for the turn (image prompt + text-route base before the image-fallback note). */
    text: string;
    /** Attachments carried on the user message (kept on the image user message, e.g. a voice note). */
    attachments?: MediaAttachment[];
    conversationId: string;
    /** True on resend: the user message already exists in history, so the image path must not re-add it. */
    imageSkipsUserMessage: boolean;
    /** The style a picture or clip is made with: the chat's choice on send, the turn's own on resend. */
    styleId?: string;
    /** Called when the text route needs a text model (image-only device) but none could be provisioned —
     *  send stashes a pending message here; resend just bails. Return value is ignored (the turn is handled). */
    onTextModelUnavailable: () => void;
  },
): Promise<ResolvedDispatch> {
  if (kind === 'video') {
    if (
      opts.attachments?.some(
        attachment =>
          attachment.type === 'image' || attachment.type === 'video',
      )
    )
      throw new Error(
        'This video model uses text prompts. Remove the image or video attachment to continue.',
      );
    if (!opts.imageSkipsUserMessage)
      deps.addMessage(opts.conversationId, {
        role: 'user',
        content: opts.text,
        attachments: opts.attachments,
        turnKind: 'video',
        ...(opts.styleId ? { mediaStyleId: opts.styleId } : {}),
      });
    const shownBefore = videoFailureShown();
    try {
      await videoSeam.generate({
        prompt: opts.text,
        conversationId: opts.conversationId,
        ...(opts.styleId ? { styleId: opts.styleId } : {}),
      });
    } catch (error) {
      // A clip that ran and failed is on its own failure card. One refused before it started (the
      // video rules, a film already being made) is said here; it is never left unhandled.
      logger.warn('[ROUTE-SM] video turn did not run:', error);
      if (videoFailureShown() === shownBefore)
        sayClipRefused(deps, opts.conversationId, error);
    } finally {
      generationService.drainQueue();
    }
    return { handled: true };
  }
  const shouldGenerateImage = kind === 'image';
  if (shouldGenerateImage && deps.activeImageModel) {
    logger.log('[ROUTE-SM] dispatch → IMAGE pipeline');
    await handleImageGenerationFn(deps, {
      prompt: opts.text,
      conversationId: opts.conversationId,
      attachments: opts.attachments,
      skipUserMessage: opts.imageSkipsUserMessage,
      styleId: opts.styleId,
    });
    return { handled: true };
  }
  logger.log(
    `[ROUTE-SM] dispatch → TEXT generation (shouldGenerateImage=${shouldGenerateImage})`,
  );
  // Text route, no text model selected (image-only device): load one / open selector.
  if (
    !shouldGenerateImage &&
    deps.hasTextModel === false &&
    !deps.activeModelInfo?.isRemote
  ) {
    const ready = await deps.ensureTextModelForChat();
    if (!ready) {
      opts.onTextModelUnavailable();
      return { handled: true };
    }
  }
  // Documents are not pasted into the question: the document index gives the model what fits
  // (services/documents/chatTurn), in this turn and every later one.
  let messageText = opts.text;
  if (shouldGenerateImage && !deps.activeImageModel)
    messageText = `[User wanted an image but no image model is loaded] ${messageText}`;
  return { handled: false, messageText };
}

type DispatchCall = {
  text: string;
  attachments?: MediaAttachment[];
  conversationId: string;
  imageMode?: 'auto' | 'force' | 'disabled' | 'video';
  assistantEnabled?: boolean;
  /** Fixed when a queued turn was sent; absent for a send that goes at once, which reads the chat's style now. */
  styleIds?: MediaStyleIds;
};
/**
 * THE routing layer: the single place a message is classified and dispatched to
 * image or text generation. Every entry point (new send, queued-message drain)
 * funnels through here, so the decision is made once and never duplicated in an
 * executor. `startTextGeneration` is the pure text executor (it does not route).
 */
async function dispatchGenerationFn(
  deps: GenerationDeps,
  call: DispatchCall,
  startTextGeneration: (
    convId: string,
    messageText: string,
    assistantEnabled?: boolean,
  ) => Promise<void>,
): Promise<void> {
  const {
    text,
    attachments,
    conversationId,
    imageMode = 'auto',
    assistantEnabled,
  } = call;
  const stopping = cancelNextMessageSuggestion();
  if (stopping) await stopping;
  if (conversationId) useNextMessageStore.getState().clear(conversationId);
  const messageTextForRoute = text;
  // [ROUTE-SM]: confirms the turn reached the router (esp. the voice path) + the
  // final routed destination — so a "pipeline never triggered" is visible in logs.
  logger.log(
    `[ROUTE-SM] dispatch text=${
      text.length
    }ch imageMode=${imageMode} hasImageModel=${!!deps.activeImageModel}`,
  );
  // ONE decision seam (resolveTurnKind); a NEW turn has no recorded kind so the route rule decides.
  const kind = await resolveTurnKind(deps, {
    text: messageTextForRoute,
    forceVideoMode: imageMode === 'video',
    forceImageMode: imageMode === 'force',
    imageEnabled: imageMode !== 'disabled',
  });
  // ONE post-decision dispatch seam, shared with resend (image-model guard + text-provision path).
  const result = await dispatchResolvedTurn(deps, kind, {
    text,
    attachments,
    conversationId,
    imageSkipsUserMessage: false,
    styleId:
      kind === 'text'
        ? undefined
        : call.styleIds
        ? call.styleIds[kind]
        : chatStyleId(conversationId, kind),
    onTextModelUnavailable: () => {
      deps.setPendingMessage?.(text, attachments);
    },
  });
  if (result.handled) return;
  deps.addMessage(conversationId, {
    role: 'user',
    content: text,
    attachments,
    turnKind: kind,
  });
  await startTextGeneration(
    conversationId,
    result.messageText,
    assistantEnabled,
  );
}
export type SendCall = {
  text: string;
  attachments?: MediaAttachment[];
  imageMode?: 'auto' | 'force' | 'disabled' | 'video';
  assistantEnabled?: boolean;
  /** While a reply runs: stop it and send this message at once instead of queueing it. */
  sendNow?: boolean;
  startGeneration: (
    convId: string,
    text: string,
    assistantEnabled?: boolean,
  ) => Promise<void>;
  setDebugInfo: SetState<any>;
};
function reportMessageSent(attachments: MediaAttachment[] | undefined): void {
  const hasImage = !!attachments?.some(
    attachment => attachment.type === 'image',
  );
  messageSent({
    hasImage,
    hasDocument: !!attachments?.some(
      attachment => attachment.type === 'document',
    ),
    toolsEnabled:
      (useAppStore.getState().settings.enabledTools?.length ?? 0) > 0,
  });
  if (hasImage) featureUsed('vision');
}
/** A new chat for the first message: it takes the draft's styles and becomes the open chat. */
function startConversation(deps: GenerationDeps, modelId: string): string {
  const conversationId = deps.createConversation(
    modelId,
    undefined,
    deps.pendingProjectId,
  );
  adoptDraftStyles(conversationId);
  deps.setActiveConversation(conversationId);
  return conversationId;
}
/**
 * A spoken turn hands the floor to the assistant the moment it is captured, and a reply hands it back once
 * it has been heard. A send that ends with no reply ever ready - no model, a model that would not load, a
 * picture that failed, an empty answer - had nothing to hand it back, so the mic stayed shut until the
 * chat was reopened. Phase `transcribing` is the floor as the capture left it: no reply became ready.
 */
function releaseVoiceTurnWithoutReply(turn?: number): void {
  const holder = voiceSession.floorTurn();
  if (holder === null) return;
  // A queued question hands back only its own floor: a later spoken turn may be waiting the same way.
  if (turn !== undefined && holder !== turn) return;
  logger.log('[TURN] send ended with no reply - handing the floor back');
  voiceSession.dispatch('replyFinished');
}

/** The spoken turn a message queued now keeps the floor for, if one is waiting for its reply. */
function queuedVoiceTurn(): { voiceTurn?: number } {
  const turn = voiceSession.floorTurn();
  return turn === null ? {} : { voiceTurn: turn };
}

/**
 * Send a queued message as the queue drains it. A spoken question kept the floor while it waited; when
 * its turn ends with no reply ever ready, that floor goes back, as for a direct send. A reply hands it
 * back itself once it has been heard.
 */
export async function handleQueuedSendFn(
  deps: GenerationDeps,
  item: QueuedMessage,
  startGeneration: (
    convId: string,
    text: string,
    assistantEnabled?: boolean,
  ) => Promise<void>,
): Promise<void> {
  // The question carries its queue ids into the chat, whichever kind of turn it becomes.
  const queuedIds = item.ids ?? [item.id];
  const addMessage: GenerationDeps['addMessage'] = (conversationId, message) =>
    deps.addMessage(conversationId, message.role === 'user' ? { ...message, queuedIds } : message);
  try {
    await dispatchGenerationFn(
      { ...deps, addMessage },
      {
        text: item.text,
        attachments: item.attachments,
        conversationId: item.conversationId,
        imageMode: item.imageMode,
        assistantEnabled: item.assistantEnabled,
        styleIds: item.styleIds,
      },
      startGeneration,
    );
  } finally {
    if (item.voiceTurn !== undefined)
      releaseVoiceTurnWithoutReply(item.voiceTurn);
  }
}

export async function handleSendFn(
  deps: GenerationDeps,
  call: SendCall,
): Promise<void> {
  let queued = false;
  try {
    queued = (await sendTurn(deps, call)) === 'queued';
  } finally {
    // A queued turn keeps the floor: its reply comes when the queue drains.
    if (!queued) releaseVoiceTurnWithoutReply();
  }
}

async function sendTurn(
  deps: GenerationDeps,
  call: SendCall,
): Promise<'queued' | 'sent'> {
  const {
    text,
    attachments,
    imageMode = 'auto',
    assistantEnabled,
    startGeneration,
  } = call;
  abortPreload(); // user acted — stop background warming so it can't block them
  // The first chat model is still downloading: the message waits in this chat's queue and goes when
  // the model arrives. A picture or a clip the person asked for goes the usual way.
  const arriving = deps.arrivingTextModel;
  if (
    arriving &&
    deps.hasTextModel === false &&
    imageMode !== 'force' &&
    imageMode !== 'video'
  ) {
    const conversationId =
      deps.activeConversationId || startConversation(deps, arriving.modelId);
    reportMessageSent(attachments);
    generationService.enqueueMessage({
      id: nextMsgId(),
      conversationId,
      text,
      attachments,
      messageText: text,
      imageMode,
      assistantEnabled,
      styleIds: {
        image: chatStyleId(conversationId, 'image'),
        video: chatStyleId(conversationId, 'video'),
      },
      waitsForModel: true,
      ...queuedVoiceTurn(),
    });
    return 'queued';
  }
  if (!deps.hasActiveModel) {
    messageBlocked('no_model');
    deps.setAlertState(
      readinessAlert(
        modelReadiness({ need: 'chat', ready: false }),
        deps.navigation,
      ),
    );
    return 'sent';
  }
  // Vision gate (shared with resend): never send an image to a model that can't do vision.
  if (blockedImageForNonVisionModel(deps, attachments)) {
    messageBlocked('no_vision');
    return 'sent';
  }
  // Asked to add a connector Pro knows: the card shows at once, beside the reply.
  offerConnectorFromMessage(text)
    .then(done => {
      if (done) deps.setAlertState(showAlert('Connectors', done));
    })
    .catch(err => logger.warn('[selfSetup] connector offer failed', err));
  callHook(HOOKS.audioStop); // stop stale TTS on the new turn (not a streaming-flag effect — see useChatScreen)
  await modelResidencyManager.reclaimSttForGeneration(); // free idle Whisper before LLM+TTS so they don't OOM on tight devices
  const targetConversationId =
    deps.activeConversationId ||
    startConversation(
      deps,
      deps.activeModelInfo?.modelId ||
        deps.activeImageModel?.id ||
        useAppStore.getState().activeVideoModelId ||
        'video',
    );
  reportMessageSent(attachments);
  // Cross-modality serialization: queue if any generation is running (routed later).
  if (
    generationService.getState().isGenerating ||
    videoSeam.isBusy() ||
    imageGenerationService.getState().isGenerating
  ) {
    const messageText = text;
    // Carry the user's forced modality through the queue so a queued force-image send is dispatched as
    // image on drain — not re-decided at 'auto' by resolveTurnKind (#510).
    const queuedId = nextMsgId();
    generationService.enqueueMessage({
      id: queuedId,
      conversationId: targetConversationId,
      text,
      attachments,
      messageText,
      imageMode,
      assistantEnabled,
      styleIds: {
        image: chatStyleId(targetConversationId, 'image'),
        video: chatStyleId(targetConversationId, 'video'),
      },
      ...queuedVoiceTurn(),
    });
    if (call.sendNow) await sendQueuedNowFn(deps, queuedId);
    return 'queued';
  }
  await dispatchGenerationFn(
    deps,
    {
      text,
      attachments,
      conversationId: targetConversationId,
      imageMode,
      assistantEnabled,
    },
    startGeneration,
  );
  return 'sent';
}
/**
 * Send one queued message at once: it moves to the front, the running reply (text, image or video) stops,
 * and the stop's drain sends it on its own. With nothing running it goes straight away.
 */
export async function sendQueuedNowFn(
  deps: Pick<GenerationDeps, 'isGeneratingImage'>,
  id: string,
): Promise<void> {
  generationService.sendQueuedNow(id);
  // The same "is anything running" rule as a send: a running video is stopped too, or the sent
  // turn would race the native video worker for memory.
  const running =
    generationService.getState().isGenerating ||
    videoSeam.isBusy() ||
    imageGenerationService.getState().isGenerating;
  if (running) await handleStopFn(deps);
  else generationService.drainQueue();
}
export async function handleStopFn(
  deps: Pick<GenerationDeps, 'isGeneratingImage'>,
): Promise<void> {
  generationSession.end('stopped');
  callHook(HOOKS.audioStop); // abort must silence TTS too — buffered-ahead sentences keep playing otherwise
  // The image X is also the remote stop signal. Start both cancellations now; waiting for the text
  // engine first leaves every paired device showing image progress while that stop call drains.
  const stops: Promise<unknown>[] = [
    generationService.stopGeneration(),
    videoSeam.cancel(),
  ];
  const taskStop = callHook<Promise<void>>(HOOKS.taskStopActive);
  if (taskStop !== undefined) stops.push(taskStop);
  if (deps.isGeneratingImage)
    stops.push(imageGenerationService.cancelGeneration());
  try {
    await Promise.all(stops);
  } catch (e) {
    logger.error('Error stopping generation:', e);
  }
}
export async function executeDeleteConversationFn(
  deps: Pick<
    GenerationDeps,
    | 'activeConversationId'
    | 'isStreaming'
    | 'clearStreamingMessage'
    | 'deleteConversation'
    | 'setActiveConversation'
    | 'navigation'
    | 'setAlertState'
  >,
): Promise<void> {
  if (!deps.activeConversationId) return;
  deps.setAlertState(hideAlert());
  // Through the OWNER: llmService is llama only, so deleting a conversation mid-reply left a LiteRT or
  // remote stream running - writing tokens into a conversation that no longer exists.
  if (deps.isStreaming) {
    await generationService.stopGeneration();
    deps.clearStreamingMessage();
  }
  // Files first; a record goes only once its file is gone (shared with the chats list).
  const notDeleted = await deleteChatImages(deps.activeConversationId);
  contextCompactionService.clearSummary(deps.activeConversationId);
  deps.deleteConversation(deps.activeConversationId);
  deps.setActiveConversation(null);
  if (notDeleted > 0) {
    // Say so before leaving, or the user never learns some images stayed in the Gallery.
    deps.setAlertState(
      imagesNotDeletedAlert(notDeleted, () => deps.navigation.goBack()),
    );
    return;
  }
  deps.navigation.goBack();
}
export type RegenerateCall = {
  setDebugInfo: SetState<any>;
  userMessage: Message;
  recordedKind?: TurnKind;
  assistantEnabled?: boolean;
};
export async function regenerateResponseFn(
  deps: GenerationDeps,
  call: RegenerateCall,
): Promise<void> {
  const { setDebugInfo, userMessage, recordedKind, assistantEnabled } = call;
  const stopping = cancelNextMessageSuggestion();
  if (stopping) await stopping;
  if (deps.activeConversationId)
    useNextMessageStore.getState().clear(deps.activeConversationId);
  logger.log(
    `[RESEND-SM] regenerate start userMsg=${userMessage.id} conv=${
      deps.activeConversationId
    } hasActiveModel=${deps.hasActiveModel} isRemote=${
      deps.activeModelInfo?.isRemote
    } hasActiveModelObj=${!!deps.activeModel} recordedKind=${
      recordedKind ?? 'none'
    }`,
  );
  if (!deps.activeConversationId || !deps.hasActiveModel) {
    logger.log('[RESEND-SM] regenerate BAIL: no conv or no active model');
    return;
  }
  const targetConversationId = deps.activeConversationId;
  // Resend starts before memory reclaim, routing, and remote preparation. Publish that fact now so
  // the existing thinking loader covers the full wait instead of appearing only when generation starts.
  const resendTurn = generationSession.begin(targetConversationId);
  await modelResidencyManager.reclaimSttForGeneration(); // free idle Whisper before the LLM reload (memory-tight)
  const messageTextForRoute = userMessage.content;
  // Same decision seam as dispatch (resolveTurnKind): a replay passes the RECORDED kind, which wins
  // verbatim — an image turn re-runs the image pipeline, NEVER re-classifies to text and fails to
  // load a text model (the 1★ resend bug). Only a legacy turn with no recorded kind classifies.
  const kind = await resolveTurnKind(deps, {
    text: messageTextForRoute,
    recordedKind,
  });
  // Persist the resolved kind on the turn. A legacy turn (no stamp) classified just now, and a
  // cancelled run must not leave the next resend to re-derive the modality from the wreckage.
  deps.updateMessageTurnKind?.(targetConversationId, userMessage.id, kind);
  // SAME post-decision dispatch seam as send: the image path is guarded on activeImageModel (so an
  // image turn resent with no image model FALLS BACK to text like send, instead of erroring), and the
  // text route provisions a text model on an image-only device (like send). skipUserMessage: the user
  // message already exists in history on resend.
  const result = await dispatchResolvedTurn(deps, kind, {
    text: userMessage.content,
    attachments: userMessage.attachments,
    conversationId: targetConversationId,
    imageSkipsUserMessage: true,
    styleId: userMessage.mediaStyleId,
    onTextModelUnavailable: () => {
      deps.setPendingMessage?.(userMessage.content, userMessage.attachments);
    },
  });
  if (result.handled) {
    // Counted where a regenerate really runs: a bail-out or a not-ready retry is not a second one.
    track('reply_regenerated');
    generationSession.end('handled');
    return;
  }
  const messageText = result.messageText;
  // Same vision gate as the send path: resending a turn whose message carries an image must not push it to a
  // model that can't do vision (would crash with "Multimodal support not enabled"). Shared gate → identical UX.
  if (blockedImageForNonVisionModel(deps, userMessage.attachments)) {
    generationSession.end('vision-blocked');
    return;
  }
  if (
    !deps.activeModelInfo?.isRemote &&
    deps.activeModel &&
    !(await ensureReadyOrAlert(deps, 'regenerate', () => {
      void (deps.nextRender?.() ?? Promise.resolve(deps)).then(d =>
        regenerateResponseFn(d, call),
      );
    }))
  ) {
    generationSession.end('not-ready');
    return;
  }
  if (!generationSession.isCurrent(resendTurn)) {
    logger.log('[RESEND-SM] turn stopped during model load; not generating');
    return;
  }
  logger.log('[RESEND-SM] regenerate → reached LLM generate path');
  track('reply_regenerated');
  // LiteRT: native history must be rewound to match the JS messages we're about to replay.
  // Dispatched via the service (no engine branch here); a no-op for engines without a KV cache.
  invalidateActiveConversation();
  const conversation = useChatStore
    .getState()
    .conversations.find(c => c.id === targetConversationId);
  const messages = modelHistory(shownMessages(conversation?.messages || []));
  const messagesUpToUser = messages
    .slice(0, messages.findIndex((m: Message) => m.id === userMessage.id) + 1)
    .map(m => (m.id === userMessage.id ? { ...m, content: messageText } : m));
  const { enabledTools, rawPrompt, localToolSupport, canUseTools } = resolveToolsAndPrompt(
    deps,
    conversation,
    messageText,
  );
  const isRemote = !!useRemoteServerStore.getState().activeRemoteTextModelId;
  // Knowledge search only when this chat or its project holds something to search.
  const activeTools = toolsForQuestion(
    toolsForTurn(enabledTools, await hasSearchableKnowledge(targetConversationId)),
    messagesUpToUser,
    { isRemote, canUseTools },
  );
  const useTextHint = !isRemote && !localToolSupport && activeTools.length > 0;
  // MCP/extension hints come solely from augmentSystemPromptForTools in the tool loop
  // (see the send path above) — adding them here too would double-inject.
  const systemPrompt = useTextHint
    ? `${rawPrompt}${buildToolSystemPromptHint(activeTools)}`
    : rawPrompt;
  // Whether the resent reply finished on its own (not stopped, no error): only then a suggestion follows.
  let replied = false;
  try {
    // Same documents as send: the project's knowledge base and the chat's attachments, rebuilt for
    // this question, with the same retry and the same [S#] links on the reply.
    const stopped = await generateWithTurnDocuments({
      conversationId: targetConversationId,
      projectId: conversation?.projectId,
      question: messageText,
      systemPrompt,
      isRemote,
      knowledgeSearch: activeTools.includes('search_knowledge_base'),
      generate: documents => {
        const promptWithDocuments = documents?.stable
          ? `${systemPrompt}\n\n${documents.stable}`
          : systemPrompt;
        const turn = documents?.turn;
        const replay = turn
          ? messagesUpToUser.map(m =>
              m.id === userMessage.id
                ? { ...m, content: `${turn}\n\n${messageText}` }
                : m,
            )
          : messagesUpToUser;
        const { prefix, filtered } = applyCompactionPrefix(
          conversation,
          promptWithDocuments,
          replay,
        );
        return generateWithCompactionRetry(
          {
            id: targetConversationId,
            prompt: promptWithDocuments,
            messages: [...prefix, ...filtered],
            setDebugInfo,
            assistantEnabled,
          },
          activeTools,
          conversation?.projectId,
        );
      },
    });
    replied = !stopped;
  } catch (error: any) {
    const msg = error?.message || 'Failed to generate response';
    const isContextOverflow = isContextOverflowError(error);
    if (isContextOverflow) {
      deps.setAlertState({
        ...showAlert(
          'This chat is too long',
          CHAT_TOO_LONG,
          [
            {
              text: 'Settings',
              onPress: () => {
                deps.setAlertState({
                  visible: false,
                  title: '',
                  message: '',
                  buttons: [],
                });
                // The alert is a native modal; wait for its 200ms close animation
                // before presenting the in-chat settings sheet on iOS.
                setTimeout(() => deps.setShowSettingsPanel?.(true), 300);
              },
            },
            {
              text: 'New chat',
              onPress: () => {
                deps.setAlertState({
                  visible: false,
                  title: '',
                  message: '',
                  buttons: [],
                });
                const modelId = deps.activeModelInfo?.modelId;
                if (modelId) {
                  // Inherit the current chat's project so the context-full continuation
                  // stays filed under the same project (Q11: it was created unfiled).
                  const newId = deps.createConversation(
                    modelId,
                    undefined,
                    conversation?.projectId,
                  );
                  deps.setActiveConversation(newId);
                }
              },
            },
          ],
        ),
        prominentMessage: true,
      });
    } else {
      deps.setAlertState(showAlert('Generation Error', msg));
    }
  }
  generationSession.end('done', resendTurn);
  // Like send: a finished reply, with nothing waiting to go next, gets a suggested next message.
  const lastMsg = useChatStore
    .getState()
    .conversations.find(c => c.id === targetConversationId)
    ?.messages.at(-1);
  if (
    replied &&
    !generationService.wasAborted() &&
    lastMsg?.role === 'assistant' &&
    lastMsg.turnStatus !== 'failed' &&
    generationService.getState().queuedMessages.length === 0
  ) {
    suggestNextMessage(targetConversationId, messageText, lastMsg);
  }
}
export type SelectProjectDeps = {
  activeConversationId: string | null | undefined;
  setConversationProject: (convId: string, projectId: string | null) => void;
  setShowProjectSelector: SetState<boolean>;
};
export function handleSelectProjectFn(
  deps: SelectProjectDeps,
  project: Project | null,
): void {
  if (deps.activeConversationId)
    deps.setConversationProject(deps.activeConversationId, project?.id || null);
  deps.setShowProjectSelector(false);
}
