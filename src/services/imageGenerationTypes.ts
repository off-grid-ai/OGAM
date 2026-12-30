/**
 * ImageGenerationService types + the pure phase predicate.
 *
 * Extracted from imageGenerationService.ts (behavior-neutral) so the service file
 * stays within the max-lines budget. imageGenerationService re-exports the public
 * symbols (ImageGenPhase, ImageGenerationState, isInFlight), so every existing
 * `import { ... } from './imageGenerationService'` keeps working unchanged.
 */
import { GeneratedImage } from '../types';

/**
 * Explicit lifecycle phase — the single source of truth for "what is image
 * generation doing right now". The UI projects this (it never assembles the
 * in-progress view from scattered flags), so the progress indicator can't flash
 * or desync: it's shown for exactly `enhancing | loading | generating | saving`
 * and hidden otherwise.
 */
export type ImageGenPhase =
  | 'idle'
  | 'enhancing'  // running the text model to enrich the prompt
  | 'loading'    // loading the image model into memory
  | 'generating' // diffusion steps running
  | 'saving'     // writing the result + adding the chat message
  | 'done'
  | 'error'
  | 'cancelled';

/** True while a generation is actively in flight (drives the progress indicator). */
export function isInFlight(phase: ImageGenPhase): boolean {
  return phase === 'enhancing' || phase === 'loading' || phase === 'generating' || phase === 'saving';
}

export interface ImageGenerationState {
  phase: ImageGenPhase;
  /** Derived from phase (isInFlight) — kept for back-compat with existing readers. */
  isGenerating: boolean;
  progress: { step: number; totalSteps: number } | null;
  status: string | null;
  previewPath: string | null;
  prompt: string | null;
  conversationId: string | null;
  /** Stable id for the assistant message this live image turn will create. */
  messageId: string | null;
  error: string | null;
  result: GeneratedImage | null;
}

export type ImageGenerationListener = (state: ImageGenerationState) => void;

export interface GenerateImageParams {
  prompt: string;
  /** A style's words (shared @offgrid/models), added after enhancement so a rewrite never drops them. */
  styleWords?: string;
  conversationId?: string;
  negativePrompt?: string;
  steps?: number;
  guidanceScale?: number;
  seed?: number;
  /** Pixels on each side. Absent: the size the person chose. */
  size?: number;
  previewInterval?: number;
  /** A retry: when the picture first failed, so failing again still belongs to the question that asked for it. */
  firstFailedAt?: number;
}

export interface ActiveImageModel {
  id: string;
  name: string;
  modelPath: string;
  backend?: string;
}

export interface RunGenerationOptions {
  params: GenerateImageParams;
  enhancedPrompt: string;
  activeImageModel: ActiveImageModel;
  steps: number;
  guidanceScale: number;
  imageWidth: number;
  imageHeight: number;
  useOpenCL: boolean;
  /** The graphics chip failed before there was a picture: draw it another way. Absent when there is none. */
  onGpuFailed?: () => Promise<GeneratedImage | null>;
  /** This is that second drawing: the picture says it was planned for the GPU and moved to the CPU. */
  movedFromGpu?: boolean;
}
