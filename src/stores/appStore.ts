import { MTP_DRAFT_TOKENS } from '@ogai/react-native';
import type { ImageParameterStore, WebSearchSettings } from '@offgrid/models';
import type { ModalityName, ProcessorPlace } from '../types';
import { videoModelDisplayName } from '../utils/modelHelpers';
import type {
  ModelEntry,
  VideoGenerationRequestContract,
} from '@offgrid/models';
import type { VideoModel } from '../services/videoModelFiles';
import type { SpeculativeMode } from '../types/speculative';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import type { RecordProvenance } from '@offgrid/sync';
import {
  DEFAULT_SILENCE_AFTER_SPEECH_MS,
  DEFAULT_SPEAKER_DRAIN_MS,
} from '@offgrid/speech';
import {
  DEFAULT_MAX_TOOL_CALLS,
  REASONING_BUDGET_AUTO,
  modelThinkingOf,
  withModelThinking,
  type ModelThinking,
  type ModelThinkingMap,
} from '@offgrid/models';
import { APP_CONFIG } from '../constants';
import type { ChatGroupBy, ChatSortBy } from '../utils/chatGrouping';
import { createHydrationGatedStorage } from '../utils/hydrationGatedStorage';
import type { MeasuredChips } from '../utils/measuredChips';
import {
  VoiceTurnMode,
  DeviceInfo,
  DownloadedModel,
  ModelRecommendation,
  ONNXImageModel,
  ImageGenerationMode,
  AutoDetectMethod,
  CacheType,
  InferenceBackend,
  INFERENCE_BACKENDS,
  LiteRTBackend,
  GeneratedImage,
  GeneratedVideo,
  runsInLiteRTService,
} from '../types';
import {
  emitChangedModelSettings,
  mobileModelSettingPatch,
} from '../services/sync/mutation';
import { createProAccessSlice, type ProAccessSlice } from './proAccessSlice';
import { createUiSlice, type UiSlice } from './uiSlice';
import {
  isExcludedTextModel,
  isSuspiciousRecoveredImageModel,
} from '../utils/modelSelectorFilters';
import { migratePersistedState } from './appStoreMigrations';
import {
  DEFAULT_FEATURE_SWITCHES,
  featureSwitchesFromStamped,
  mergeStampedFeatureSwitches,
  stampFeatureSwitch,
  withFeatureSwitch,
  type FeatureSwitches,
  type StampedFeatureSwitches,
  type Picks,
  type SwitchableFeature,
} from '@offgrid/features';
import { repairedTextSelection } from '../services/activeModelService/selectedTextModel';
import { DEFAULT_IMAGE_STEPS } from '../utils/imageGenAdvice';

type OnboardingChecklist = {
  downloadedModel: boolean;
  loadedModel: boolean;
  sentMessage: boolean;
  triedImageGen: boolean;
  exploredSettings: boolean;
  createdProject: boolean;
};

export type AppSettings = {
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  /** Emergency ceiling for tool calls made by one response. Shared by every text engine and UI. */
  maxToolCalls: number;
  topP: number;
  repeatPenalty: number;
  contextLength: number;
  nThreads: number;
  /** 0 is "auto": the shared backend row's batch (128 on HTP, 512 elsewhere). */
  nBatch: number;
  imageGenerationMode: ImageGenerationMode;
  autoDetectMethod: AutoDetectMethod;
  classifierModelId: string | null;
  videoParams: Record<string, Partial<VideoGenerationRequestContract>>;
  videoSeed: number;
  videoNegative: string;
  /** Unset until the person chooses: on for a video model that needs described prompts (shared videoNeedsDescription). */
  describeVideoPrompts?: boolean;
  imageSteps: number;
  /** Saved settings were checked for the old default of 50 steps (appStoreMigrations). */
  imageStepsChecked: boolean;
  /** sd.cpp models keep their own steps, guidance and size, as on Off Grid Desktop (shared
   *  ImageParameterStore): one global value would give a 4-step Lightning model 50 steps. */
  imageParameterOverrides?: ImageParameterStore;
  imageGuidanceScale: number;
  imageThreads: number;
  imageWidth: number;
  imageHeight: number;
  imageUseOpenCL: boolean;
  enhanceImagePrompts: boolean;
  /** Android: a newer llama.cpp engine downloads and installs without an app update (services/engineUpdates). */
  engineUpdates: boolean;
  enableGpu: boolean;
  gpuLayers: number;
  flashAttn: boolean;
  /** Speculative decoding: several tokens are drafted per step and verified in one pass. */
  speculativeDecoding: boolean;
  /** What drafts them: the model's own MTP layers or head, repeated text (n-gram, any model), or a
   *  draft head file made for the model (DFlash, EAGLE-3). */
  speculativeMode: SpeculativeMode;
  /** MTP draft tokens per step: the shared, cited default (llama.cpp's own 3). */
  speculativeDraftMax: number;
  /** Aggressive model loading: commit more RAM + a smaller reserve so large models
   *  load (with a "Load Anyway" override when the budget still blocks). Off by
   *  default (behaviour-neutral). Single source of truth read by both the Settings
   *  screen and the in-chat settings; projected onto the residency manager. */
  aggressiveModelLoading: boolean;
  /** How the residency manager handles multiple models (single source of truth read
   *  by both settings surfaces, projected onto the manager via loadPolicySync):
   *  'conservative' = one model at a time; 'balanced' = co-reside within budget;
   *  'aggressive' = co-reside with a larger RAM commitment. */
  modelLoadingMode?: 'conservative' | 'balanced' | 'aggressive';
  /** How the Chats list groups and orders chats (its menu, like Claude's). Optional: absent means
   *  the default, so settings saved before these existed need no migration. */
  chatsGroupBy?: ChatGroupBy;
  chatsSortBy?: ChatSortBy;
  cacheType: CacheType;
  showGenerationDetails: boolean;
  /** Voice-mode bubbles show their words under the player. One choice for every bubble, kept across
   *  launches: most transcripts are a few lines, so they start shown. Optional so installs persisted
   *  before it read as shown. */
  showVoiceTranscripts?: boolean;
  /**
   * How a voice turn begins and ends.
   *
   *  - 'tap'       you start it and you stop it
   *  - 'silence'   you start it, it ends when you stop speaking
   *  - 'handsfree' you start listening, it begins when you speak and ends when you stop
   */
  voiceTurnMode: VoiceTurnMode;
  /** The pause that ends a spoken turn, in ms. The person's trade between lag and being cut off
   *  mid-thought; defaults and choices live in @offgrid/speech. */
  voiceSilenceAfterSpeechMs: number;
  /** The wait after a reply finishes before the mic may reopen, in ms. Covers the speaker's
   *  physical tail - too short and the recorder hears the assistant's own voice. */
  voiceSpeakerDrainMs: number;
  enabledTools: string[];
  /** Where web_search sends searches. Optional so installs persisted before it read as built in. The
   *  key for a key provider lives in the Keychain (services/webSearchKey), never here. */
  webSearch?: WebSearchSettings;
  thinkingEnabled: boolean;
  /** Cap on the tokens the model may spend thinking per reply. REASONING_BUDGET_AUTO (0) sends no
   *  cap so the model reasons for as long as it wants. Applies only while Thinking is on; the
   *  answer still streams after the cap closes the thinking block. Optional so installs persisted
   *  before this setting read as auto. */
  reasoningBudget?: number;
  /** Each text model's own thinking switch and budget, keyed by modelThinkingKey. thinkingEnabled and
   *  reasoningBudget above are the ACTIVE model's values, swapped in on a model change. Optional so
   *  installs persisted before it read as empty. */
  thinkingByModel?: ModelThinkingMap;
  /** What a model nobody has chosen for yet starts with: the app-wide values from before thinking
   *  was kept per model. Captured on the first model swap. */
  thinkingFallback?: ModelThinking;
  /** Offer a suggested next message after each reply (chat settings). Optional: absent means on, so
   *  installs saved before it need no migration. */
  chatSuggestions?: boolean;
  /** Where each modality runs, as Fastest settings measured or decided it (npu / gpu / cpu).
   *  Optional: absent means each loader keeps its own default. */
  modalityBackends?: Partial<Record<ModalityName, ProcessorPlace>>;
  inferenceBackend: InferenceBackend;
  /** True once the user has explicitly picked an inference backend in Settings.
   *  While false, the boot-time backendSync may upgrade the default to the GPU
   *  path when the device supports it; once true, that auto-selection never
   *  overrides the user's choice. Defaults to false (the current default was
   *  auto-selected). */
  liteRTBackend: LiteRTBackend;
  liteRTTemperature: number;
  liteRTTopP: number;
  liteRTMaxTokens: number;
  /** Auto-discover remote LLMs: the background LAN scan that finds + auto-adds Ollama / LM Studio /
   *  gateway servers. Fresh installs are OFF (never scan the network unprompted); a one-time
   *  migration turns it ON for users who already had a gateway. `undefined` = never set (reads OFF).
   *  Optional so the migration can distinguish "never set" from an explicit choice. */
  autoDiscoverRemoteModels?: boolean;
  /** LAN server types to probe when Scan network is used. */
  remoteScanKinds?: Array<'gateway' | 'ollama' | 'lmstudio'>;
  /** Opt-in analytics consent. Per device: never part of the synced model settings. */
  analyticsUsage: boolean;
  analyticsCrashes: boolean;
  /** The person has seen the consent choice (Auto Setup or a prompt). */
  analyticsAsked: boolean;
  /** When a consent prompt was last shown, so a declined prompt waits 30 days. */
  analyticsLastPromptAt: number | null;
};

type ThemeMode = 'system' | 'light' | 'dark';

export interface AppState extends ProAccessSlice, UiSlice {
  showSyncStatusBar: boolean;
  setShowSyncStatusBar: (visible: boolean) => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  hasCompletedOnboarding: boolean;
  setOnboardingComplete: (complete: boolean) => void;
  /** The person left model setup (skipped it, or chose there): the app no longer opens on it. */
  modelSetupLeft: boolean;
  leaveModelSetup: () => void;
  /** What onboarding asked: the groups and features picked. Null when nothing was picked (skipped,
   *  or set up before onboarding asked): the app then looks as it always did. */
  onboardingPicks: Picks | null;
  setOnboardingPicks: (picks: Picks | null) => void;
  /** Features turned off in Settings › Features. On unless the person turned one off. */
  featureSwitches: FeatureSwitches;
  /** When each switch was last flipped, here or on a paired device: the latest flip wins. */
  featureSwitchStamps: StampedFeatureSwitches;
  setFeatureSwitch: (id: SwitchableFeature, on: boolean) => void;
  /** A paired device's switches: each later flip wins here. */
  applyPeerFeatureSwitches: (theirs: StampedFeatureSwitches) => void;
  onboardingChecklist: OnboardingChecklist;
  checklistDismissed: boolean;
  completeChecklistStep: (key: string) => void;
  dismissChecklist: () => void;
  resetChecklist: () => void;
  deviceInfo: DeviceInfo | null;
  modelRecommendation: ModelRecommendation | null;
  setDeviceInfo: (info: DeviceInfo) => void;
  setModelRecommendation: (rec: ModelRecommendation) => void;
  downloadedModels: DownloadedModel[];
  setDownloadedModels: (models: DownloadedModel[]) => void;
  addDownloadedModel: (model: DownloadedModel) => void;
  removeDownloadedModel: (modelId: string) => void;
  activeModelId: string | null;
  setActiveModelId: (modelId: string | null) => void;
  /** The text model that is ACTUALLY loaded in native memory right now (engine-agnostic — llama OR litert),
   *  as opposed to activeModelId (the SELECTED model, which may be selected-but-not-yet-loaded or evicted).
   *  A reactive projection of ActiveModelService's authoritative loaded state — the SINGLE source every
   *  surface reads for "currently loaded", so the model sheet and the overview can't disagree (device
   *  2026-07-14: sheet read llmService.getLoadedModelPath() — llama-only + stale — while the overview read
   *  activeModelId). Not persisted (a relaunch has nothing loaded). */
  loadedTextModelId: string | null;
  setLoadedTextModelId: (modelId: string | null) => void;
  /** The active text model's key in settings.thinkingByModel. Not persisted. */
  thinkingModelKey: string | null;
  /** Make `key` the active text model for thinking: its own thinking switch and budget become the
   *  live ones. Called by modelThinkingSync only. */
  setThinkingModel: (key: string | null) => void;
  /** The image model in memory now, the same projection as loadedTextModelId. Not persisted. */
  loadedImageModelId: string | null;
  setLoadedImageModelId: (modelId: string | null) => void;
  /** The active text model was EVICTED to free RAM (e.g. an image/TTS load in voice mode)
   *  while still selected. Drives the chat "tap to continue" reload affordance so a big
   *  model that got unloaded can be brought back on demand. Set by the service, cleared
   *  when a text model loads. Not persisted (a relaunch has nothing loaded to evict). */
  textModelEvicted: boolean;
  setTextModelEvicted: (evicted: boolean) => void;
  /** Last text model the user explicitly selected. Persists across residency
   *  eviction so routing can reload it on demand. */
  lastTextModelId: string | null;
  setLastTextModelId: (modelId: string | null) => void;
  isLoadingModel: boolean;
  setIsLoadingModel: (loading: boolean) => void;
  modelMaxContext: number | null;
  setModelMaxContext: (ctx: number | null) => void;
  settings: AppSettings;
  modelSettingProvenance: Record<string, RecordProvenance>;
  updateSettings: (settings: Partial<AppSettings>) => void;
  applySyncedModelSetting: (
    wireKey: string,
    fields: Record<string, unknown>,
    provenance?: RecordProvenance,
  ) => void;
  resetSettings: () => void;
  downloadedVideoModels: VideoModel[];
  videoDownloads: Record<string, ModelEntry>;
  activeVideoModelId: string | null;
  setActiveVideoModelId: (id: string | null) => void;
  addDownloadedVideoModel: (model: VideoModel) => void;
  removeDownloadedVideoModel: (id: string) => void;
  setVideoDownload: (id: string, model: ModelEntry | null) => void;
  downloadedImageModels: ONNXImageModel[];
  activeImageModelId: string | null;
  setDownloadedImageModels: (models: ONNXImageModel[]) => void;
  addDownloadedImageModel: (model: ONNXImageModel) => void;
  removeDownloadedImageModel: (modelId: string) => void;
  setActiveImageModelId: (modelId: string | null) => void;
  isGeneratingImage: boolean;
  imageGenerationProgress: { step: number; totalSteps: number } | null;
  imageGenerationStatus: string | null;
  imagePreviewPath: string | null;
  setIsGeneratingImage: (generating: boolean) => void;
  setImageGenerationProgress: (
    progress: { step: number; totalSteps: number } | null,
  ) => void;
  setImageGenerationStatus: (status: string | null) => void;
  setImagePreviewPath: (path: string | null) => void;
  generatedImages: GeneratedImage[];
  generatedVideos: GeneratedVideo[];
  addGeneratedVideo: (video: GeneratedVideo) => void;
  removeGeneratedVideo: (videoId: string) => void;
  removeVideosByConversationId: (conversationId: string) => string[];
  addGeneratedImage: (image: GeneratedImage) => void;
  removeGeneratedImage: (imageId: string) => void;
  removeImagesByConversationId: (conversationId: string) => string[];
  clearGeneratedImages: () => void;
  /** Image models that have completed at least one generation. The FIRST run for a
   *  model compiles/warms the backend (OpenCL kernels on Android, the CoreML model
   *  on iOS) and takes ~120s — this drives the one-time warm-up notice on BOTH
   *  platforms, persisted so it only shows once per model. */
  warmedImageModels: string[];
  markImageModelWarmed: (modelId: string) => void;
  textGenerationCount: number;
  imageGenerationCount: number;
  incrementTextGenerationCount: () => number;
  incrementImageGenerationCount: () => number;
  /**
   * The rating ask in chat is done for good: the person tapped Rate or "Don't ask again". Only the
   * rating ask sets it; GitHub lives in Settings and never touches it. (Key kept from the old
   * "Support Open-Source AI" sheet so earlier answers still hold.)
   */
  hasEngagedSharePrompt: boolean;
  /** When the person last said "Not now" to the rating ask. */
  ratingNotNowAt: number | null;
  setRatingNotNow: () => void;
  /** The backend the "Use fastest settings" benchmark measured fastest on this device. */
  speedBenchmarkBackend: InferenceBackend | null;
  /** What measuring found for each model, by model id: a chip can be right with one model and wrong with another. */
  measuredChips: Record<string, MeasuredChips>;
  /** The chip being measured right now. Still saved at launch: the app closed on it (see migratePersistedState). */
  measuringBackend: { backend: InferenceBackend; build: string } | null;
  /** The chips the app closed on while measuring, with the app build it happened in. That build does not measure them again. */
  closedAppBackends: Partial<Record<InferenceBackend, string>>;
  /** LiteRT models whose graphics-chip load ran out of time, with the app build it happened in. That build loads them on
   *  the processor; the next one tries the graphics chip again. */
  slowGpuLoads: Record<string, string>;
  setSlowGpuLoad: (modelId: string, build: string) => void;
  /** The person tapped a choice under Text model hardware: the app never changes it by itself. */
  textHardwarePicked: boolean;
  setTextHardwarePicked: () => void;
  setMeasuringBackend: (measuring: { backend: InferenceBackend; build: string } | null) => void;
  setSpeedBenchmark: (result: MeasuredChips & {
    modelId: string; fastest: InferenceBackend; closedApp: Partial<Record<InferenceBackend, string>>;
  }) => void;
  setHasEngagedSharePrompt: (v: boolean) => void;
  toolCountHintDismissed: boolean;
  /** Whether the person wants a smarter model than their quick starter. Asked once; null until they answer. */
  smarterModelAnswer: 'yes' | 'no' | null;
  setSmarterModelAnswer: (answer: 'yes' | 'no') => void;
  /** The one chat a smarter model was offered in: later chats don't ask again. Each reply's own row still can. */
  smarterOfferChatId: string | null;
  setSmarterOfferChatId: (conversationId: string) => void;
  /** The smarter model whose "is ready" card was closed: they keep the small one on purpose. */
  smarterReadyClosedFor: string | null;
  closeSmarterReady: (modelId: string) => void;
  /** The chat model they last changed away from: never one to offer. */
  leftChatModelId: string | null;
  setLeftChatModelId: (modelId: string) => void;
  /** This person's saved 50 picture steps is the old default, and 28 has not been recommended yet (PictureStepsCard). */
  pictureStepsNoteDue: boolean;
  setPictureStepsNoteShown: () => void;
  /** The person opened this phone's settings from the "finish with the screen off" line, so it is not shown again. */
  screenOffHintDone: boolean;
  setScreenOffHintDone: () => void;
  /** The Boost promo version the person closed; a newer version shows the promo once more. */
  boostPromoClosedVersion: string | null;
  closeBoostPromo: (version: string) => void;
  setToolCountHintDismissed: () => void;
  loadedSettings: Partial<AppSettings> | null;
  setLoadedSettings: (settings: Partial<AppSettings> | null) => void;
}

const DEFAULT_CHECKLIST: OnboardingChecklist = {
  downloadedModel: false,
  loadedModel: false,
  sentMessage: false,
  triedImageGen: false,
  exploredSettings: false,
  createdProject: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  // ONE owner for the default persona. This was its own copy, and `projectStore` a third - three texts for
  // one idea, all opening with the same sentence. That matters beyond tidiness: `systemPrompt` is a SYNCED
  // model setting, so whichever copy a device happens to hold is the one that travels to its peers.
  systemPrompt: APP_CONFIG.defaultSystemPrompt,
  temperature: 0.7,
  maxTokens: 1024,
  maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  topP: 0.9,
  repeatPenalty: 1.1,
  contextLength: 4096,
  nThreads: 0,
  nBatch: 0,
  speculativeDecoding: false,
  speculativeMode: 'mtp' as SpeculativeMode,
  speculativeDraftMax: MTP_DRAFT_TOKENS,
  imageGenerationMode: 'auto' as ImageGenerationMode,
  autoDetectMethod: 'pattern' as AutoDetectMethod,
  classifierModelId: null,
  videoParams: {},
  videoSeed: -1,
  videoNegative: '',
  imageSteps: DEFAULT_IMAGE_STEPS,
  imageStepsChecked: true,
  imageGuidanceScale: 7.5,
  imageThreads: 4,
  imageWidth: 512,
  imageHeight: 512,
  imageUseOpenCL: true,
  enhanceImagePrompts: false,
  engineUpdates: true,
  enableGpu: Platform.OS === 'ios',
  inferenceBackend:
    Platform.OS === 'ios' ? INFERENCE_BACKENDS.METAL : INFERENCE_BACKENDS.CPU,
  gpuLayers: 99,
  flashAttn: true,
  aggressiveModelLoading: false,
  modelLoadingMode: 'balanced',
  cacheType: 'q8_0' as CacheType,
  showGenerationDetails: false,
  // Ends on silence by default: a turn that waits for a tap is the thing people ask us to fix.
  // 'tap' is for anyone who pauses mid-thought and wants the recorder to keep waiting.
  voiceTurnMode: 'silence' as VoiceTurnMode,
  voiceSilenceAfterSpeechMs: DEFAULT_SILENCE_AFTER_SPEECH_MS,
  voiceSpeakerDrainMs: DEFAULT_SPEAKER_DRAIN_MS,
  enabledTools: ['web_search', 'read_url', 'search_knowledge_base'],
  thinkingEnabled: false,
  reasoningBudget: REASONING_BUDGET_AUTO,
  liteRTBackend: 'gpu',
  liteRTTemperature: 0.7,
  liteRTTopP: 0.9,
  liteRTMaxTokens: 4096,
  analyticsUsage: false,
  analyticsCrashes: false,
  analyticsAsked: false,
  analyticsLastPromptAt: null,
};

/** The chat model answers through liteRTService (LiteRT or MLX), which reads the liteRT… settings. */
export const selectIsLiteRT = (state: AppState): boolean =>
  runsInLiteRTService(state.downloadedModels.find(m => m.id === state.activeModelId)?.engine);

type PersistedAppState = ReturnType<typeof persistedAppState>;

const appStorage = createHydrationGatedStorage<PersistedAppState>(
  AsyncStorage,
  (previous, next) =>
    (Object.keys(next) as (keyof PersistedAppState)[]).every(
      key => previous[key] === next[key],
    ),
);

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      showSyncStatusBar: false,
      setShowSyncStatusBar: visible => set({ showSyncStatusBar: visible }),
      themeMode: 'system' as ThemeMode,
      setThemeMode: mode => set({ themeMode: mode }),
      ...createUiSlice(set),
      hasCompletedOnboarding: false,
      setOnboardingComplete: complete =>
        set({ hasCompletedOnboarding: complete }),
      modelSetupLeft: false,
      leaveModelSetup: () => set({ modelSetupLeft: true }),
      onboardingPicks: null,
      setOnboardingPicks: picks => set({ onboardingPicks: picks }),
      featureSwitches: DEFAULT_FEATURE_SWITCHES,
      featureSwitchStamps: {},
      setFeatureSwitch: (id, on) =>
        set(state => ({
          featureSwitches: withFeatureSwitch(state.featureSwitches, id, on),
          featureSwitchStamps: stampFeatureSwitch(state.featureSwitchStamps, id, on, Date.now()),
        })),
      applyPeerFeatureSwitches: theirs =>
        set(state => {
          const stamps = mergeStampedFeatureSwitches(state.featureSwitchStamps, theirs);
          return {
            featureSwitchStamps: stamps,
            featureSwitches: { ...state.featureSwitches, ...featureSwitchesFromStamped(stamps) },
          };
        }),
      onboardingChecklist: { ...DEFAULT_CHECKLIST },
      checklistDismissed: false,
      completeChecklistStep: key =>
        set(state => ({
          onboardingChecklist: { ...state.onboardingChecklist, [key]: true },
        })),
      dismissChecklist: () => set({ checklistDismissed: true }),
      resetChecklist: () =>
        set({
          checklistDismissed: false,
          onboardingChecklist: { ...DEFAULT_CHECKLIST },
        }),
      deviceInfo: null,
      modelRecommendation: null,
      setDeviceInfo: info => set({ deviceInfo: info }),
      setModelRecommendation: rec => set({ modelRecommendation: rec }),
      downloadedModels: [],
      setDownloadedModels: models =>
        set(state => {
          const downloadedModels = models.filter(m => !isExcludedTextModel(m));
          return {
            downloadedModels,
            activeModelId: repairedTextSelection({
              activeModelId: state.activeModelId,
              lastTextModelId: state.lastTextModelId,
              classifierModelId: state.settings.classifierModelId,
              models: downloadedModels,
            }),
          };
        }),
      addDownloadedModel: model =>
        set(state => {
          if (isExcludedTextModel(model)) return state;
          return {
            downloadedModels: [
              ...state.downloadedModels.filter(m => m.id !== model.id),
              model,
            ],
          };
        }),
      removeDownloadedModel: modelId =>
        set(state => ({
          downloadedModels: state.downloadedModels.filter(
            m => m.id !== modelId,
          ),
          activeModelId:
            state.activeModelId === modelId ? null : state.activeModelId,
          measuredChips: Object.fromEntries(Object.entries(state.measuredChips).filter(([id]) => id !== modelId)),
          slowGpuLoads: Object.fromEntries(Object.entries(state.slowGpuLoads).filter(([id]) => id !== modelId)),
        })),
      activeModelId: null,
      setActiveModelId: modelId => set({ activeModelId: modelId }),
      loadedTextModelId: null,
      setLoadedTextModelId: modelId => set({ loadedTextModelId: modelId }),
      thinkingModelKey: null,
      setThinkingModel: key => {
        const state = get();
        if (key === state.thinkingModelKey) return;
        const before = state.settings;
        const fallback = before.thinkingFallback ?? {
          thinking: before.thinkingEnabled,
          budget: before.reasoningBudget ?? REASONING_BUDGET_AUTO,
        };
        const live = modelThinkingOf(before.thinkingByModel ?? {}, key, {
          thinking: fallback.thinking ?? false,
          budget: fallback.budget ?? REASONING_BUDGET_AUTO,
        });
        const after = {
          ...before,
          thinkingFallback: fallback,
          thinkingEnabled: live.thinking ?? false,
          reasoningBudget: live.budget,
        };
        set({ thinkingModelKey: key, settings: after });
        emitChangedModelSettings(before, after);
      },
      loadedImageModelId: null,
      setLoadedImageModelId: modelId => set({ loadedImageModelId: modelId }),
      textModelEvicted: false,
      setTextModelEvicted: evicted => set({ textModelEvicted: evicted }),
      lastTextModelId: null,
      setLastTextModelId: modelId => set({ lastTextModelId: modelId }),
      isLoadingModel: false,
      setIsLoadingModel: loading => set({ isLoadingModel: loading }),
      modelMaxContext: null,
      setModelMaxContext: ctx => set({ modelMaxContext: ctx }),
      settings: { ...DEFAULT_SETTINGS },
      modelSettingProvenance: {},
      updateSettings: newSettings => {
        const before = get().settings;
        const after = { ...before, ...newSettings };
        // A thinking choice belongs to the active model: keep it in that model's own entry too.
        const patch: ModelThinking = {
          ...(newSettings.thinkingEnabled !== undefined && { thinking: newSettings.thinkingEnabled }),
          ...(newSettings.reasoningBudget !== undefined && { budget: newSettings.reasoningBudget }),
        };
        if (Object.keys(patch).length > 0) {
          after.thinkingByModel = withModelThinking(
            before.thinkingByModel ?? {},
            get().thinkingModelKey,
            patch,
          );
        }
        set({ settings: after });
        emitChangedModelSettings(before, after);
      },
      applySyncedModelSetting: (wireKey, fields, provenance) => {
        const patch = mobileModelSettingPatch(wireKey, fields);
        if (patch) {
          set(state => ({
            settings: { ...state.settings, ...(patch as Partial<AppSettings>) },
            modelSettingProvenance: provenance
              ? {
                  ...state.modelSettingProvenance,
                  [wireKey]:
                    state.modelSettingProvenance[wireKey] ?? provenance,
                }
              : state.modelSettingProvenance,
          }));
        }
      },
      resetSettings: () => {
        const before = get().settings;
        // Consent resets to off (analytics opts out); whether the person was already asked does not,
        // so a reset never brings back the one-time prompt.
        const after = {
          ...DEFAULT_SETTINGS,
          analyticsAsked: before.analyticsAsked,
          analyticsLastPromptAt: before.analyticsLastPromptAt,
        };
        set({ settings: after });
        emitChangedModelSettings(before, after);
      },
      // Image models (ONNX-based)
      downloadedVideoModels: [],
      videoDownloads: {},
      activeVideoModelId: null,
      setActiveVideoModelId: id => set({ activeVideoModelId: id }),
      addDownloadedVideoModel: model =>
        set(state => ({
          downloadedVideoModels: [
            ...state.downloadedVideoModels.filter(m => m.id !== model.id),
            { ...model, name: videoModelDisplayName(model.id, model.name) },
          ],
        })),
      removeDownloadedVideoModel: id =>
        set(state => ({
          downloadedVideoModels: state.downloadedVideoModels.filter(
            m => m.id !== id,
          ),
          activeVideoModelId:
            state.activeVideoModelId === id ? null : state.activeVideoModelId,
        })),
      setVideoDownload: (id, model) =>
        set(state => {
          const videoDownloads = { ...state.videoDownloads };
          if (model) {
            videoDownloads[id] = {
              ...model,
              name: videoModelDisplayName(model.id, model.name),
            };
          } else delete videoDownloads[id];
          return { videoDownloads };
        }),
      downloadedImageModels: [],
      activeImageModelId: null,
      setDownloadedImageModels: models =>
        set({
          downloadedImageModels: models.filter(
            m => !isSuspiciousRecoveredImageModel(m),
          ),
        }),
      addDownloadedImageModel: model =>
        set(state => {
          if (isSuspiciousRecoveredImageModel(model)) return state;
          return {
            downloadedImageModels: [
              ...state.downloadedImageModels.filter(m => m.id !== model.id),
              model,
            ],
          };
        }),
      removeDownloadedImageModel: modelId =>
        set(state => ({
          downloadedImageModels: state.downloadedImageModels.filter(
            m => m.id !== modelId,
          ),
          activeImageModelId:
            state.activeImageModelId === modelId
              ? null
              : state.activeImageModelId,
        })),
      setActiveImageModelId: modelId => set({ activeImageModelId: modelId }),
      // Image generation state
      isGeneratingImage: false,
      imageGenerationProgress: null,
      imageGenerationStatus: null,
      imagePreviewPath: null,
      setIsGeneratingImage: generating =>
        set({ isGeneratingImage: generating }),
      setImageGenerationProgress: progress =>
        set({ imageGenerationProgress: progress }),
      setImageGenerationStatus: status =>
        set({ imageGenerationStatus: status }),
      setImagePreviewPath: path => set({ imagePreviewPath: path }),
      // Gallery
      generatedImages: [],
      generatedVideos: [],
      addGeneratedVideo: video =>
        set(state => ({
          generatedVideos: [
            video,
            ...state.generatedVideos.filter(item => item.id !== video.id),
          ],
        })),
      removeGeneratedVideo: videoId =>
        set(state => ({
          generatedVideos: state.generatedVideos.filter(
            video => video.id !== videoId,
          ),
        })),
      removeVideosByConversationId: conversationId => {
        const videos = get().generatedVideos.filter(video => video.conversationId === conversationId);
        set(state => ({ generatedVideos: state.generatedVideos.filter(video => video.conversationId !== conversationId) }));
        return videos.map(video => video.id);
      },
      addGeneratedImage: image =>
        set(state => ({
          // One entry per image: the Gallery's disk sync and the generator may both add the same one.
          generatedImages: [image, ...state.generatedImages.filter(img => img.id !== image.id)],
        })),
      removeGeneratedImage: imageId =>
        set(state => ({
          generatedImages: state.generatedImages.filter(
            img => img.id !== imageId,
          ),
        })),
      removeImagesByConversationId: conversationId => {
        const state = get();
        const imagesToRemove = state.generatedImages.filter(
          img => img.conversationId === conversationId,
        );
        const imageIds = imagesToRemove.map(img => img.id);
        set({
          generatedImages: state.generatedImages.filter(
            img => img.conversationId !== conversationId,
          ),
        });
        return imageIds;
      },
      clearGeneratedImages: () => set({ generatedImages: [] }),
      warmedImageModels: [],
      markImageModelWarmed: modelId =>
        set(state =>
          state.warmedImageModels.includes(modelId)
            ? state
            : { warmedImageModels: [...state.warmedImageModels, modelId] },
        ),
      textGenerationCount: 0,
      imageGenerationCount: 0,
      incrementTextGenerationCount: () => {
        const c = get().textGenerationCount + 1;
        set({ textGenerationCount: c });
        return c;
      },
      incrementImageGenerationCount: () => {
        const c = get().imageGenerationCount + 1;
        set({ imageGenerationCount: c });
        return c;
      },
      hasEngagedSharePrompt: false,
      ratingNotNowAt: null,
      setRatingNotNow: () => set({ ratingNotNowAt: Date.now() }),
      speedBenchmarkBackend: null,
      measuredChips: {},
      measuringBackend: null,
      closedAppBackends: {},
      slowGpuLoads: {},
      setSlowGpuLoad: (modelId, build) => set(state => ({ slowGpuLoads: { ...state.slowGpuLoads, [modelId]: build } })),
      textHardwarePicked: false,
      setTextHardwarePicked: () => set({ textHardwarePicked: true }),
      setMeasuringBackend: measuring => set({ measuringBackend: measuring }),
      setSpeedBenchmark: ({ modelId, fastest, right, wrong, unmeasured, closedApp }) =>
        set(state => ({
          speedBenchmarkBackend: fastest,
          measuredChips: { ...state.measuredChips, [modelId]: { right, wrong, unmeasured, fastest } },
          closedAppBackends: closedApp,
        })),
      setHasEngagedSharePrompt: v => set({ hasEngagedSharePrompt: v }),
      ...createProAccessSlice(state => set(state)),
      toolCountHintDismissed: false,
      smarterModelAnswer: null,
      setSmarterModelAnswer: answer => set({ smarterModelAnswer: answer }),
      smarterOfferChatId: null,
      setSmarterOfferChatId: conversationId => set({ smarterOfferChatId: conversationId }),
      smarterReadyClosedFor: null,
      closeSmarterReady: modelId => set({ smarterReadyClosedFor: modelId }),
      leftChatModelId: null,
      setLeftChatModelId: modelId => set({ leftChatModelId: modelId }),
      pictureStepsNoteDue: false,
      setPictureStepsNoteShown: () => set({ pictureStepsNoteDue: false }),
      screenOffHintDone: false,
      setScreenOffHintDone: () => set({ screenOffHintDone: true }),
      setToolCountHintDismissed: () => set({ toolCountHintDismissed: true }),
      boostPromoClosedVersion: null,
      closeBoostPromo: version => set({ boostPromoClosedVersion: version }),
      loadedSettings: null,
      setLoadedSettings: settings => set({ loadedSettings: settings }),
    }),
    {
      name: 'local-llm-app-storage',
      storage: appStorage.storage,
      onRehydrateStorage: appStorage.onRehydrateStorage(),
      merge: appStorage.merge<AppState>((persisted, current) =>
        migratePersistedState(persisted, current, {
          defaultSettings: DEFAULT_SETTINGS,
          documentsPath: RNFS.DocumentDirectoryPath,
        }),
      ),
      partialize: persistedAppState,
    },
  ),
);
appStorage.attach(useAppStore);

/** Settles once every change made so far is on disk: for a note that has to outlive the app being killed. */
export const waitForAppStateSaved = (): Promise<void> => appStorage.waitForWrites();

function persistedAppState(state: AppState) {
  return {
    showSyncStatusBar: state.showSyncStatusBar,
    themeMode: state.themeMode,
    textSize: state.textSize,
    backgroundDots: state.backgroundDots,
    animations: state.animations,
    touchAnimations: state.touchAnimations,
    boostPromoClosedVersion: state.boostPromoClosedVersion,
    smarterModelAnswer: state.smarterModelAnswer,
    smarterOfferChatId: state.smarterOfferChatId,
    smarterReadyClosedFor: state.smarterReadyClosedFor,
    leftChatModelId: state.leftChatModelId,
    hasCompletedOnboarding: state.hasCompletedOnboarding,
    modelSetupLeft: state.modelSetupLeft,
    onboardingPicks: state.onboardingPicks,
    featureSwitches: state.featureSwitches,
    featureSwitchStamps: state.featureSwitchStamps,
    onboardingChecklist: state.onboardingChecklist,
    checklistDismissed: state.checklistDismissed,
    activeModelId: state.activeModelId,
    lastTextModelId: state.lastTextModelId,
    settings: state.settings,
    modelSettingProvenance: state.modelSettingProvenance,
    activeVideoModelId: state.activeVideoModelId,
    downloadedVideoModels: state.downloadedVideoModels,
    videoDownloads: state.videoDownloads,
    activeImageModelId: state.activeImageModelId,
    generatedImages: state.generatedImages,
    generatedVideos: state.generatedVideos,
    warmedImageModels: state.warmedImageModels,
    textGenerationCount: state.textGenerationCount,
    imageGenerationCount: state.imageGenerationCount,
    hasEngagedSharePrompt: state.hasEngagedSharePrompt,
    ratingNotNowAt: state.ratingNotNowAt,
    pictureStepsNoteDue: state.pictureStepsNoteDue,
    screenOffHintDone: state.screenOffHintDone,
    speedBenchmarkBackend: state.speedBenchmarkBackend,
    measuredChips: state.measuredChips,
    measuringBackend: state.measuringBackend,
    closedAppBackends: state.closedAppBackends,
    slowGpuLoads: state.slowGpuLoads,
    textHardwarePicked: state.textHardwarePicked,
    hasRegisteredPro: state.hasRegisteredPro,
    // Persist eviction so a relaunch cannot grant Pro while the roster is offline.
    proDeviceAdmission: state.proDeviceAdmission,
    licenceRemovedBy: state.licenceRemovedBy,
    devProDisabled: state.devProDisabled,
    proBannerDismissed: state.proBannerDismissed,
    desktopPromoDismissed: state.desktopPromoDismissed,
    proAhaTriggeredBy: state.proAhaTriggeredBy,
    loadedSettings: state.loadedSettings,
  };
}
