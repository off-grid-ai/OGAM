import type { EngineDevice } from '@offgrid/models';
import type { appleChip, SocVendor } from '@ogai/react-native';
import type {
  RecordProvenance,
  SyncedAssistantTimelineEntry,
  SyncedToolArtifact,
  SyncedTurnStatus,
} from '@offgrid/sync';
// Model source and credibility types
export type ModelSource =
  | 'offgrid'
  | 'lmstudio'
  | 'official'
  | 'verified-quantizer'
  | 'community';

export interface ModelCredibility {
  source: ModelSource;
  isOfficial: boolean; // From the original model creator (Meta, Microsoft, etc.)
  isVerifiedQuantizer: boolean; // From trusted quantization providers (LM Studio, TheBloke, etc.)
  verifiedBy?: string; // Who verified this (e.g., "LM Studio", "Original Author")
}
// Model-related types
export interface ModelInfo {
  id: string;
  name: string;
  author: string;
  description: string;
  downloads: number;
  likes: number;
  tags: string[];
  lastModified: string;
  files: ModelFile[];
  credibility?: ModelCredibility;
  modelType?: 'text' | 'vision' | 'code';
  paramCount?: number;
  minRamGB?: number;
  /** Active parameters per token, in billions, for a mixture-of-experts model. */
  activeParams?: number;
  /** An upload of this model carries an MTP head: replies can come faster. */
  hasMtp?: boolean;
  /** The model Hugging Face says this one was made from. */
  madeFrom?: string;
  /** A newer model that does this one's job better. */
  newer?: string;
  /** Other uploads of the same model (repo ids), shown as one result. */
  variants?: string[];
  /** A research (non-commercial) licence. */
  nonCommercial?: boolean;
}

export interface ModelFile {
  name: string;
  size: number;
  quantization: string;
  downloadUrl: string;
  sha256?: string;
  // Companion mmproj for vision models
  mmProjFile?: {
    name: string;
    size: number;
    downloadUrl: string;
    sha256?: string;
  };
  // A model Hugging Face split into several files: every part in order, the first being this file.
  // `size` is then the whole model's; llama.cpp loads all parts from the first part's path.
  parts?: Array<{ name: string; size: number; downloadUrl: string; sha256?: string }>;
  // A projector already on the phone that this repo no longer ships (its name in the models folder):
  // linked to the model again once it arrives, on a retry too.
  keptProjectorFileName?: string;
  // LiteRT-specific: whether this .litertlm file supports vision input. Used by
  // buildDownloadedModel to set liteRTVision on the resulting DownloadedModel.
  // Unset for non-LiteRT files and for LiteRT files imported locally where the
  // capability is unknown.
  liteRTVision?: boolean;
  // LiteRT-specific: whether this .litertlm file accepts audio input directly
  // (e.g. Gemma 4 E2B/E4B). Same plumbing as liteRTVision.
  liteRTAudio?: boolean;
  /** The context a LiteRT file was built for, where its publisher says. */
  contextTokens?: number;
}

/** What is saved with a download because the file alone does not say it (savedFileFacts). */
export type SavedFileFacts = Pick<ModelFile, 'keptProjectorFileName' | 'liteRTVision' | 'liteRTAudio' | 'contextTokens'>;

export type ModelEngine = 'llama' | 'litert' | 'mlx';

/**
 * Where a model's files actually came from, recorded at the moment we fetched them.
 *
 * The `id` on a model record is a DISPLAY key (`repo/file`). It was doing double duty as a remote
 * address - vision repair rebuilt a Hugging Face repo id by splitting it at its last slash - which
 * works only for models whose id happens to be a repo path. A model that arrived by device
 * transfer, or was imported from local storage, produced a repo id Hugging Face has never heard of,
 * and HF answers an unknown repo with 401, so the user was shown a raw auth error for a file that
 * was simply never from HF.
 *
 * Provenance is a fact we are told at download time. Record it then; never re-derive it later.
 */
export interface ModelOrigin {
  /** Hugging Face repo id, e.g. "ggml-org/SmolVLM-500M-Instruct-GGUF". */
  repoId: string;
  /**
   * The commit the files came from. A projector fetched from `main` months after the weights can be
   * a different build than the weights it must match, so repair pins the same revision.
   */
  revision: string;
  /** Path of the primary file inside the repo. */
  path: string;
}

interface DownloadedModelBase {
  id: string;
  name: string;
  author: string;
  filePath: string;
  fileName: string;
  fileSize: number;
  quantization: string;
  downloadedAt: string;
  credibility?: ModelCredibility;
  /** Absent for local imports (no upstream) and for records written before this field existed. */
  origin?: ModelOrigin;
  /** Its download ended with every byte its publisher listed. Absent for imports, files found on the phone and older records. */
  downloadedWhole?: boolean;
  /** False when the model card says the model does not reason; unknown until the card is read. */
  reasoning?: boolean;
}

export interface LlamaDownloadedModel extends DownloadedModelBase {
  engine: 'llama';
  isVisionModel?: boolean;
  mmProjPath?: string;
  mmProjFileName?: string;
  mmProjFileSize?: number;
}

/** A model litert.ts runs: a LiteRT file, or on an iPhone an MLX folder (`filePath` is its first weights file). */
export interface LiteRTDownloadedModel extends DownloadedModelBase {
  engine: 'litert' | 'mlx';
  liteRTVision: boolean;
  // Whether this model accepts audio input directly (no Whisper STT needed).
  // Optional: absent for locally-imported models where capability is unknown.
  liteRTAudio?: boolean;
  /** The context the file was built for, when known. A larger setting is cut to it. */
  maxContextTokens?: number;
}

export type DownloadedModel = LlamaDownloadedModel | LiteRTDownloadedModel;

/** The engines behind litert.ts. Everything else, a record with no engine too, runs in llama.cpp. */
export const runsInLiteRTService = (engine: string | undefined): boolean => engine === 'litert' || engine === 'mlx';

export function isLiteRTModel(m: DownloadedModel): m is LiteRTDownloadedModel {
  return runsInLiteRTService(m.engine);
}

export interface PersistedDownloadInfo extends SavedFileFacts {
  modelId: string;
  fileName: string;
  quantization: string;
  author: string;
  totalBytes: number;
  mainFileSize?: number;
  mmProjFileName?: string;
  mmProjFileSize?: number;
  mmProjLocalPath?: string | null;
  mmProjDownloadId?: string;
  // Image model metadata (for restoring downloads after app kill)
  imageModelName?: string;
  imageModelDescription?: string;
  imageModelSize?: number;
  imageModelStyle?: string;
  imageModelBackend?: string;
  imageModelRepo?: string;
  imageDownloadType?: 'zip' | 'multifile';
}

export interface DownloadProgress {
  downloadId?: string;
  modelId: string;
  fileName: string;
  bytesDownloaded: number;
  totalBytes: number;
  progress: number;
}

// SoC detection types
export interface SoCInfo {
  vendor: SocVendor;
  hasNPU: boolean;
  qnnVariant?: '8gen2' | '8gen1' | 'min';
  appleChip?: ReturnType<typeof appleChip>;
}

export interface ImageModelRecommendation {
  recommendedBackend: 'qnn' | 'mnn' | 'coreml' | 'all';
  qnnVariant?: '8gen2' | '8gen1' | 'min';
  /** Substrings matched against model name to identify recommended models */
  recommendedModels?: string[];
  bannerText: string;
  warning?: string;
  compatibleBackends: Array<'mnn' | 'qnn' | 'coreml' | 'sd'>;
  /** sd.cpp runs only on the CPU here (OGAI-E's sdPicturesOnCpu): its models are listed, not picks. */
  sdCppOnCpu?: boolean;
}

// Hardware-related types
export interface DeviceInfo {
  totalMemory: number;
  usedMemory: number;
  availableMemory: number;
  deviceModel: string;
  systemName: string;
  systemVersion: string;
  isEmulator: boolean;
}

export interface ModelRecommendation {
  recommendedQuantization: string;
  recommendedModels: string[];
  warning?: string;
}

// Media attachment types
/** One passage an answer may cite as `[S#]`: which document and page. */
export interface DocumentCitation {
  /** "S3" */
  id: string;
  documentId: string;
  name: string;
  page: number;
  label?: string;
  snippet: string;
}

export interface MediaAttachment {
  id: string;
  type: 'image' | 'document' | 'audio' | 'video';
  uri: string;
  mimeType?: string;
  width?: number;
  height?: number;
  fileName?: string;
  textContent?: string; // documents: extracted text
  /** documents: SHA-256 of the file, its identity in the chat's document index */
  documentId?: string;
  /** documents: pages (or text parts) the index read */
  pageCount?: number;
  fileSize?: number; // documents: file size in bytes
  audioFormat?: 'wav' | 'mp3'; // audio attachments: format for model input
  audioDurationSeconds?: number; // audio attachments: recorded duration in seconds
  /**
   * The peer has NAMED this file and its bytes have not arrived.
   *
   * A synced file is announced before it is sent, and until now the bubble showed nothing at all in
   * that gap - so a generated image on its way from another device was indistinguishable from one
   * that was never coming. Everything needed to draw it is already in the announcement: the name,
   * the size, the type and the dimensions. Only `uri` is empty, which is why it must not be read
   * while this is true.
   */
  pending?: boolean;
}

// Generation metadata - details about how a message was generated
export interface GenerationMeta {
  /**
   * Whether GPU was used for inference.
   *
   * Optional because a message SYNCED from another device carries the facts that travel (which tools
   * it was offered) and none of the local ones - this device did not run that inference, so claiming
   * gpu:false would be inventing a measurement.
   */
  gpu?: boolean;
  /** GPU backend name (e.g., 'Metal', 'CPU') */
  gpuBackend?: string;
  /** OGAI-E: where this reply ran against the shared router plan, with any fallback named. Local only. */
  engine?: import('@offgrid/models').EngineRanOn;
  /** Number of GPU layers offloaded */
  gpuLayers?: number;
  /** Model name used for generation */
  modelName?: string;
  /** Tokens per second — overall including prefill (text generation only) */
  tokensPerSecond?: number;
  /** Tokens per second — decode only, excluding prefill (text generation only) */
  decodeTokensPerSecond?: number;
  /** Tokens per second — prefill/prompt processing speed (LiteRT only) */
  prefillTokensPerSecond?: number;
  /** Time to first token in milliseconds (text generation only) */
  timeToFirstToken?: number;
  /** Token count (text generation only) */
  tokenCount?: number;
  contextPromptTokens?: number;
  contextWindowTokens?: number;
  /** Prompt count is estimated rather than provider-reported. */
  contextEstimate?: boolean;
  /** Model load/init time in seconds */
  modelLoadTimeSeconds?: number;
  /** Image or video generation steps */
  steps?: number;
  /** Image or video guidance scale */
  guidanceScale?: number;
  /** Image or video resolution */
  resolution?: string;
  frames?: number;
  fps?: number;
  seed?: number;
  cacheType?: string; // KV cache quantization type
  /** Tool names sent to the model for this turn (built-in + routed MCP/ext tools). */
  routedToolNames?: string[];
  /** True when the reply was cut off at the n_predict cap without an EOS token (B15). */
  truncated?: boolean;
  /** True when the reply ended before the model finished, with no cap, Stop or full context (a backend fault). */
  endedEarly?: boolean;
}

// Chat-related types
export interface Message {
  id: string;
  /**
   * Stable cross-device identity. Persisted messages always carry this; transient
   * prompt-only messages may omit it because they never enter the sync log.
   */
  uuid?: string;
  /** The message this one follows (its uuid); messages with the same parent are versions of each
   *  other (utils/chatThread). Absent on messages saved before versions. */
  parent?: string;
  /** When this version was last chosen (epoch ms); the latest-chosen version is shown. */
  selectedAt?: number;
  /** Display only: where this shown message sits among its versions, when it has others. */
  threadVersions?: { index: number; count: number };
  /** Immutable device attribution for portable Sync records. */
  provenance?: RecordProvenance;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  /** Reasoning/thinking content parsed by llama.rn (separate from response content) */
  reasoningContent?: string;
  /** Transient provider reasoning used to continue a remote tool-call round. */
  reasoningDetails?: Array<Record<string, unknown>>;
  timestamp: number;
  isStreaming?: boolean;
  isThinking?: boolean;
  /** USER messages only: the modality this turn was DISPATCHED as, stamped when the router decides.
   *  A resend replays this fact instead of re-deriving the turn's kind from whatever replies survived —
   *  a cancelled image turn leaves only the "Enhanced prompt" reply and no image, and inferring from
   *  that made the retry a TEXT turn (device-confirmed on Android and iOS). Absent on turns recorded
   *  before this field existed; those still fall back to the reply scan. */
  turnKind?: 'text' | 'image' | 'video';
  /** USER messages sent from the queue: the ids they had there, so a waiting question is known by itself and
   *  not by its words. This phone's own; not synced. */
  queuedIds?: string[];
  /** USER image and video turns: the style (shared @offgrid/models id) the turn was made with. A retry
   *  or Restyle reads it from here, so the turn keeps its own look whatever the chat picks next. */
  mediaStyleId?: string;
  /** ASSISTANT video messages: the film (Pro Video Studio story) this card shows. */
  videoStoryId?: string;
  /** Indicates this is a system info message (model loaded/unloaded, etc.) */
  isSystemInfo?: boolean;
  attachments?: MediaAttachment[];
  /** ASSISTANT messages: the document passages this answer could cite, in [S#] order. */
  documentSources?: DocumentCitation[];
  /** TOOL messages: what went wrong, in words for the person, when the tool failed. `content` is the model's copy. */
  toolError?: string;
  /** Generation duration in milliseconds */
  generationTimeMs?: number;
  /** Metadata about how the message was generated */
  generationMeta?: GenerationMeta;
  /** Tool call ID (for tool result messages) */
  toolCallId?: string;
  /** Tool calls made by the assistant */
  toolCalls?: Array<{ id?: string; name: string; arguments: string }>;
  /** Completed, display-only tool artifacts admitted from synced message context. */
  toolArtifacts?: SyncedToolArtifact[];
  /** Ordered reasoning and tool events carried by a synced assistant turn. */
  timeline?: SyncedAssistantTimelineEntry[];
  /** Terminal outcome for this turn, including a deliberate user stop. */
  turnStatus?: SyncedTurnStatus;
  /** Tool name (for tool result messages) */
  toolName?: string;
  /** True when this assistant message was generated while interfaceMode === 'audio' */
  isAudioModeMessage?: boolean;
  /** Audio-mode message payload (saved voice note / synthesized clip): the on-disk audio
   *  file path, a precomputed waveform envelope, and the clip duration. Read by the pro
   *  audio UI (MessageAudioMode / AudioMessageBubble) and set by the TTS save path.
   *  Optional — only audio-mode messages carry them. (Distinct from the same-named field
   *  on MediaAttachment above, which describes an inbound audio attachment.) */
  audioPath?: string;
  waveformData?: number[];
  audioDurationSeconds?: number;
}

export interface Conversation {
  id: string;
  /** Immutable device attribution for portable Sync records. */
  provenance?: RecordProvenance;
  title: string;
  modelId: string;
  messages: Message[];
  createdAt: string;
  updatedAt: string;
  projectId?: string;
  compactionSummary?: string;
  compactionCutoffMessageId?: string;
}

// Hugging Face API types
export interface HFModelSearchResult {
  _id: string;
  id: string;
  modelId: string;
  author: string;
  sha: string;
  lastModified: string;
  private: boolean;
  disabled: boolean;
  gated: boolean | string;
  downloads: number;
  likes: number;
  tags: string[];
  cardData?: {
    license?: string;
    language?: string[];
    pipeline_tag?: string;
  };
  siblings?: HFModelFile[];
}

interface HFModelFile {
  rfilename: string;
  size?: number;
  blobId?: string;
  lfs?: {
    size: number;
    sha256: string;
    pointerSize: number;
  };
}

export interface ONNXImageModel {
  id: string;
  name: string;
  description: string;
  modelPath: string;
  downloadedAt: string;
  size: number;
  style?: string;
  backend?: 'mnn' | 'qnn' | 'coreml' | 'sd';
  attentionVariant?: 'split_einsum' | 'original';
}

// NOTE: the authoritative ImageGenerationState lives in
// services/imageGenerationService.ts (phase-derived) and is re-exported from
// services/index.ts. The duplicate that used to sit here was imported by nobody
// (every consumer takes the service's version) — removed to kill the drift risk.

export type ImageGenerationMode = 'auto' | 'manual';
export type AutoDetectMethod = 'pattern' | 'llm';
export type CacheType = 'f16' | 'q8_0' | 'q4_0';

/**
 * How a voice turn begins and ends. Re-exported from @offgrid/speech, which OWNS it - desktop renders
 * the same modes, so a second definition here is how the two would drift.
 *
 * Voice mode only. Chat dictation is someone typing with their voice - they pause to think, and the
 * recorder must wait for them - so it always behaves as 'tap' regardless of this.
 */
export type { VoiceTurnMode } from '@offgrid/speech';
export type InferenceBackend = 'cpu' | 'opencl' | 'htp' | 'metal';
export type LiteRTBackend = 'cpu' | 'gpu' | 'npu';
export const INFERENCE_BACKENDS = {
  CPU: 'cpu' as InferenceBackend,
  OPENCL: 'opencl' as InferenceBackend,
  HTP: 'htp' as InferenceBackend,
  METAL: 'metal' as InferenceBackend,
} as const;
/** 'auto' = smart detect, 'force' = always generate image, 'disabled' = never */
export type ImageModeState = 'auto' | 'force' | 'disabled' | 'video';

export interface GeneratedVideo {
  id: string;
  provenance?: RecordProvenance;
  prompt: string;
  negativePrompt?: string;
  videoPath: string;
  fileName?: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSeconds: number;
  steps: number;
  guidance: number;
  seed: number;
  modelId: string;
  createdAt: string;
  conversationId?: string;
  /** A clip made with Extend: the colours of the first clip it goes back to, which the next one is matched to. */
  chainColours?: { y: number; u: number; v: number; sat: number; spread?: number };
}

export interface GeneratedImage {
  id: string;
  /** Immutable device attribution for portable Sync records. */
  provenance?: RecordProvenance;
  prompt: string;
  negativePrompt?: string;
  imagePath: string;
  /**
   * The file's own name, as every device knows it. NEVER derived from `imagePath`.
   *
   * A received file is stored under `<syncId>-<name>` so two files with one name cannot collide, and
   * that is a LOCAL convention. Taking the portable name from the local path let the convention onto
   * the wire, so the name gained another syncId on every hop - `<id>-<id>-img.png` - until it would
   * have passed what a filesystem accepts. Message attachments always carried this; generated images
   * did not, which is why only they grew.
   */
  fileName?: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  /** The chip the engine says drew it, when it says so. */
  device?: EngineDevice;
  /** The chip Core ML was asked for: it does not say which one it used. */
  requestedDevice?: EngineDevice;
  modelId: string;
  createdAt: string;
  conversationId?: string;
}

export interface ImageGenerationParams {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidanceScale?: number;
  seed?: number;
  useOpenCL?: boolean;
}
export interface ImageGenerationProgress {
  step: number;
  totalSteps: number;
  progress: number;
}
export interface Project {
  id: string;
  /** Immutable device attribution for portable Sync records. */
  provenance?: RecordProvenance;
  name: string;
  description: string;
  systemPrompt: string;
  icon?: string;
  createdAt: string;
  updatedAt: string;
}
export type BackgroundDownloadStatus =
  | 'pending'
  | 'running'
  | 'retrying'
  | 'paused'
  | 'waiting_for_network'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type BackgroundDownloadReasonCode =
  | 'none'
  | 'network_lost'
  | 'network_timeout'
  | 'server_unavailable'
  | 'download_interrupted'
  | 'disk_full'
  | 'file_corrupted'
  | 'empty_response'
  | 'user_cancelled'
  | 'http_401'
  | 'http_403'
  | 'http_404'
  | 'http_416'
  | 'http_429'
  | 'client_error'
  | 'save_failed'
  | 'finalize_failed'
  | 'unknown_error';
export interface BackgroundDownloadInfo {
  downloadId: string;
  fileName: string;
  modelId: string;
  status: BackgroundDownloadStatus;
  bytesDownloaded: number;
  totalBytes: number;
  localUri?: string;
  startedAt: number;
  reason?: string;
  reasonCode?: BackgroundDownloadReasonCode;
  /** Raw JSON persisted with the download row by the JS layer at start time. */
  metadataJson?: string;
  /** The key the JS layer gave the download (a video pack's file: `video-file:<pack>/<file>`). */
  modelKey?: string;
}
export interface DebugInfo {
  systemPrompt: string;
  originalMessageCount: number;
  managedMessageCount: number;
  truncatedCount: number;
  formattedPrompt: string;
  estimatedTokens: number;
  maxContextLength: number;
  contextUsagePercent: number;
}
// Remote server types
export type { RemoteServer, RemoteModel, RemoteModelCapabilities, ServerTestResult, RemoteMediaModelIds, RemoteModelCategory, RemoteModelOption, RemoteModelCatalog } from './remoteServer';
export { remoteServerCapabilities } from './remoteServer';

/** A modality as the shared backend policy names it (@offgrid/models BackendModality, phone subset). */
export type ModalityName = 'llm' | 'image' | 'video' | 'stt' | 'tts' | 'embeddings';
/** Where a modality runs, in the words people see. */
export type ProcessorPlace = 'npu' | 'gpu' | 'cpu';
