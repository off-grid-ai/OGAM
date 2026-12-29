import {
  effectiveImageParameter,
  resolveImageParameters,
  standardImageModelDefaults,
  type ImageParameterStore,
} from '@offgrid/models';
import { DEFAULT_IMAGE_STEPS, MAX_IMAGE_STEPS, SWEET_SPOT_SIZE } from '../utils/imageGenAdvice';

type ImageParameterModel = { id: string; name?: string; backend?: string };

const DEFAULT_GUIDANCE = 7.5;

/** The model keeps its own steps and guidance: every sd.cpp model, and a few-step one on a native engine. */
export function hasOwnImageParameters(model: ImageParameterModel): boolean {
  return model.backend === 'sd' || standardImageModelDefaults(model.name || model.id).fewStep;
}

/**
 * A few-step model on a native engine (Realistic Vision Hyper and HyperSpire on the NPU) still draws at the 50 steps
 * and guidance it always had. It is made for about 10 steps at guidance 2 (the shared defaults); that waits until
 * the same picture at both settings has been looked at on a phone. Then this function goes.
 */
function keepsOldImageParameters(model: ImageParameterModel): boolean {
  return model.backend !== 'sd' && hasOwnImageParameters(model);
}

/** Native legacy packs keep their fixed size limit; SD uses the shared model policy. */
export function mobileImageParameterDefaults(model: ImageParameterModel) {
  if (model.backend !== 'sd') {
    return { steps: keepsOldImageParameters(model) ? MAX_IMAGE_STEPS : DEFAULT_IMAGE_STEPS, guidanceScale: DEFAULT_GUIDANCE, size: 512 };
  }
  const defaults = resolveImageParameters(model, undefined);
  return { steps: defaults.steps, guidanceScale: defaults.cfgScale, size: defaults.size };
}

export function mobileImageSizeLimit(model: ImageParameterModel): number {
  return model.backend === 'sd' ? resolveImageParameters(model, undefined).size : 512;
}

export interface MobileImageParameterSettings {
  imageParameterOverrides?: ImageParameterStore | null;
  imageSteps?: number | null;
  imageGuidanceScale?: number | null;
  imageWidth?: number | null;
}

export interface MobileImageParameterRequest {
  steps?: number;
  guidanceScale?: number;
  size?: number;
}

const positiveFinite = (value: number | null | undefined): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;

/** Adapt Mobile's current settings shape into the shared model-specific policy. */
export function resolveMobileImageParameters(
  model: ImageParameterModel,
  settings: MobileImageParameterSettings,
  request: MobileImageParameterRequest = {},
): { steps: number; guidanceScale: number; size: number } {
  // A model with its own values reads the shared per-model store; the other native packs share one global set.
  const own = hasOwnImageParameters(model);
  const resolved = resolveImageParameters(model, own ? settings.imageParameterOverrides : null);
  const defaults = mobileImageParameterDefaults(model);
  if (!own) {
    resolved.steps = positiveFinite(settings.imageSteps) ?? defaults.steps;
    resolved.cfgScale = positiveFinite(settings.imageGuidanceScale) ?? defaults.guidanceScale;
  } else if (keepsOldImageParameters(model)) {
    const picked = settings.imageParameterOverrides?.[model.id];
    // The global number counts here as it always did, unless it is only the family default.
    const global = settings.imageSteps === DEFAULT_IMAGE_STEPS ? undefined : positiveFinite(settings.imageSteps);
    resolved.steps = positiveFinite(picked?.steps) ?? global ?? defaults.steps;
    resolved.cfgScale = positiveFinite(picked?.cfgScale) ?? positiveFinite(settings.imageGuidanceScale) ?? defaults.guidanceScale;
  }
  if (model.backend !== 'sd') {
    resolved.size = positiveFinite(settings.imageWidth) ?? defaults.size;
  }
  return {
    steps: effectiveImageParameter(
      positiveFinite(request.steps),
      resolved.steps,
    ),
    guidanceScale: effectiveImageParameter(
      positiveFinite(request.guidanceScale),
      resolved.cfgScale,
    ),
    size: Math.min(mobileImageSizeLimit(model), positiveFinite(request.size) ?? Math.max(SWEET_SPOT_SIZE, resolved.size)),
  };
}
