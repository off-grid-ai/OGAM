import {
  effectiveImageParameter,
  resolveImageParameters,
  standardImageModelDefaults,
  type ImageParameterStore,
} from '@offgrid/models';
import { DEFAULT_IMAGE_STEPS, SWEET_SPOT_SIZE } from '../utils/imageGenAdvice';

type ImageParameterModel = { id: string; name?: string; backend?: string };

/** The model keeps its own steps and guidance: every sd.cpp model, and a few-step one on a native engine. The two
 *  offered for the NPU, Realistic Vision Hyper and HyperSpire, are made for about 10 steps at low guidance. */
export function hasOwnImageParameters(model: ImageParameterModel): boolean {
  return model.backend === 'sd' || standardImageModelDefaults(model.name || model.id).fewStep;
}

/** Native legacy packs keep their fixed size limit; SD uses the shared model policy. */
export function mobileImageParameterDefaults(model: ImageParameterModel) {
  const defaults = resolveImageParameters(model, undefined);
  return {
    ...(hasOwnImageParameters(model)
      ? { steps: defaults.steps, guidanceScale: defaults.cfgScale }
      : { steps: DEFAULT_IMAGE_STEPS, guidanceScale: 7.5 }),
    size: model.backend === 'sd' ? defaults.size : 512,
  };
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
