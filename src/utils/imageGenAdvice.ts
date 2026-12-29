import { standardImageModelDefaults } from '@offgrid/models';

/**
 * Advice for the GPU (mnn) image-generation path — the slow, quality-sensitive one used
 * when the device has no compatible NPU. Warn about settings below the minimum
 * resolution or step count. The NPU (qnn) and CoreML (ANE) paths get no advice.
 *
 * Pure + data-driven: it branches on the backend AS DATA (not a Platform/device check),
 * so it's unit-testable and the same rule drives the card on every surface.
 */
export interface ImageGenAdvice {
  /** Surface the advisory card at all (any tip applies). */
  show: boolean;
  /** Steps are below the quality floor for the GPU path. */
  raiseSteps: boolean;
  /** Resolution is below what SD1.5 can render coherently → garbage output. */
  raiseSize: boolean;
}

/** Below this, GPU-path output is visibly undercooked (muddy). */
export const QUALITY_STEP_FLOOR = 20;
/**
 * Minimum selectable resolution. This floor is separate from the 512x512 default.
 */
export const SWEET_SPOT_SIZE = 256;

/** The most steps the slider offers. */
export const MAX_IMAGE_STEPS = 50;
/**
 * The steps a picture on a native engine (MNN, QNN, Core ML) takes until the person picks a number: the shared
 * default of its model family. A few-step model has its own (hasOwnImageParameters). Absolute Reality's author asks for 25 to 30 (civitai.com/models/81458). It was 50: a picture on a OnePlus 10T's CPU took 15
 * minutes (Test Lab, 29 Dec 2026).
 */
export const DEFAULT_IMAGE_STEPS = standardImageModelDefaults('').defaultSteps;
/** The default up to 0.0.136, saved with everyone's settings whether they chose it or not. */
export const OLD_DEFAULT_IMAGE_STEPS = 50;

export function getImageGenAdvice(opts: {
  backend?: string | null;
  steps: number;
  width: number;
}): ImageGenAdvice {
  // Only the mnn (GPU/CPU) path is slow + step/size-sensitive. qnn (NPU) / coreml (ANE)
  // are fast and fixed-resolution, so tuning there isn't the same trade-off.
  if (opts.backend !== 'mnn') {
    return { show: false, raiseSteps: false, raiseSize: false };
  }
  const raiseSteps = opts.steps < QUALITY_STEP_FLOOR;
  const raiseSize = opts.width > 0 && opts.width < SWEET_SPOT_SIZE;
  return { show: raiseSteps || raiseSize, raiseSteps, raiseSize };
}
