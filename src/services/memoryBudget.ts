/**
 * Whether a download suits this phone, as the lists and pickers say it before anything loads: the fit rule shared with
 * the computer. How much memory models may take once they load is OGAI-E's (modelLimitMB, makeRoom).
 */
import { Platform } from 'react-native';
import { fitTier, PHONE_FIT_BUDGET, phoneFitBudget, type FitBudget, type FitTier } from '@offgrid/models';

/**
 * Is a model file "Too big" for this phone under the shared fit rule? The device-aware fit primitive that
 * every download-warning decision and the detail-list compatibility filter compute
 * from — a static per-model flag was device-blind and fired on every device. Zero-IO
 * so it is unit-testable; callers pass the RAM read from the device boundary
 * (hardwareService.getTotalMemoryGB).
 */
export function fileExceedsBudget(sizeBytes: number, ramGB: number, budget: FitBudget = PHONE_FIT_BUDGET): boolean {
  return modelFitTier(sizeBytes, ramGB, budget) === 'wontFit';
}

/** The fit budget for a GGUF chat model on this phone: an iPhone maps its weights, Android copies
 *  them (shared rule). With the phone's RAM, an Android budget shrinks with the loader's share below
 *  12 GB. Other models (image, speech, LiteRT on Android) are not mapped: they keep PHONE_FIT_BUDGET. */
export function textModelBudget(ramGB?: number): FitBudget {
  return phoneFitBudget(Platform.OS === 'ios' ? 'ios' : 'android', ramGB);
}

/** The one fit verdict (shared with Desktop) for a download of this size on this phone: the
 *  shared rule with the phone budget. Cards, the detail list and the pickers all read this. */
export function modelFitTier(sizeBytes: number, ramGB: number, budget: FitBudget = PHONE_FIT_BUDGET): FitTier {
  return fitTier(sizeBytes / 1e9, ramGB, budget);
}
