/**
 * Memory budget — shared physical caps and model-load policies by device/platform.
 *
 * Both consumers use these physical caps; dirty models additionally require a
 * live-available-RAM check in the residency manager:
 *  - the residency manager (capacity planning + eviction), and
 *  - OGAI-E's memory check when a chat model loads, as the limit it is given (llmLoadPlan).
 *
 * The safe fraction is device + platform aware (NOT flat) because the fixed OS+app
 * baseline is a big slice of 4GB but a small slice of 12GB, and on iOS we hold
 * com.apple.developer.kernel.increased-memory-limit which raises the per-process
 * cap well above the default:
 *  - ≤4GB: 0.50 (≈2GB on a 4GB device — safe in practice; the dynamic real-free-RAM
 *    guard tightens further under real pressure),
 *  - 6-8GB: 0.60,
 *  - 12GB+: 0.78 iOS / 0.70 Android (so a 12GB iPhone runs a 7GB model a flat 60%
 *    wrongly rejected).
 * This fraction is the absolute PHYSICAL ceiling; dirty model loads also respect
 * live available RAM so the residency manager does not load into swap.
 *
 * Previously two places computed this independently (a 0.6 in the residency policy
 * AND a separate device-tiered fraction in the model-load check); unifying it here
 * is the fix.
 *
 * ── Load policy ────────────────────────────────────────────────────────────────
 * The SAME functions are parameterised by a `LoadPolicy` so "aggressive mode" is a
 * single data-driven knob, NOT an `if (aggressive)` scattered through the load path:
 *  - 'balanced' (default): the conservative behaviour above. Every existing caller
 *    that omits the policy gets exactly this, so the default is behaviour-neutral.
 *  - 'aggressive': commit a larger fraction of RAM and hold a smaller OS reserve,
 *    so big models (e.g. a 21GB MoE on a 24GB phone, a 3GB LiteRT model whose dirty
 *    footprint the balanced dynamic guard rejects on a 12GB phone) are allowed to
 *    load. The reserve floor is reduced but NEVER removed — that is the "lenient
 *    safeguard": we still keep the OS + app baseline alive rather than guaranteeing
 *    an instant jetsam.
 *
 * "Load Anyway" (the per-load override that forces past the fit gate) is a separate,
 * ALWAYS-available escape hatch — not gated by this policy. Aggressive mode changes
 * the default budget so fewer loads need forcing; the override remains the explicit,
 * per-load, user-confirmed way to push past whatever budget is in effect.
 * The one exception (Mac, 18 Dec 2026, after a Google Play rejection): an image model that needs more
 * memory than the phone has is not offered it (imageModelMemory's imageModelExceedsPhone).
 */
import { Platform } from 'react-native';
import { fitTier, PHONE_FIT_BUDGET, phoneFitBudget, phoneLoaderShare, type FitBudget, type FitTier } from '@offgrid/models';

/**
 * How the residency manager handles multiple models:
 *  - 'conservative': ONE model at a time — loading any model evicts every other
 *    (no co-residency), the safest on tight devices.
 *  - 'balanced' (default): co-reside models while the RAM budget holds; evict
 *    lowest-priority/LRU when a new model doesn't fit.
 *  - 'aggressive': balanced co-residency but commits a larger share of RAM (smaller
 *    OS reserve) so bigger models load before the gate refuses.
 * (A per-load "Load Anyway" override is separate and works in every mode.)
 */
export type LoadPolicy = 'conservative' | 'balanced' | 'aggressive';

/** Never commit the last ~1.5GB — OS + app baseline must always have headroom. */
export const MEMORY_RESERVE_MB = 1500;
/** Aggressive mode still keeps a floor alive (lenient, not absent). */
export const AGGRESSIVE_RESERVE_MB = 800;
// (Removed the override survival-floor cluster — OVERRIDE_SURVIVAL_FLOOR_MB /
// ANDROID_OVERRIDE_SURVIVAL_FLOOR_MB / overrideSurvivalFloorMB.) It was defined but never wired to
// any caller, so it enforced nothing, and the product decision is that "Load Anyway" gives the user
// FULL control — they accept the OOM risk, the app does not impose a hard floor they can't cross.

type Plat = 'ios' | 'android' | string;

/** OS/app reserve (MB) that is never committed to models, by policy. */
export function memoryReserveMB(policy: LoadPolicy = 'balanced'): number {
  return policy === 'aggressive' ? AGGRESSIVE_RESERVE_MB : MEMORY_RESERVE_MB;
}

/** Safe fraction of total RAM this process may commit to models, by device tier. */
export function modelBudgetFraction(
  totalRamGB: number,
  platform: Plat = Platform.OS,
  policy: LoadPolicy = 'balanced',
): number {
  if (policy === 'aggressive') {
    // Lenient: use more of RAM. Low-RAM tiers stay comparatively cautious (a 60%
    // slice of 4GB is already close to what the OS will tolerate), high-RAM/entitled
    // tiers push near the physical ceiling so a 21GB model fits a 24GB phone.
    if (totalRamGB <= 4) return 0.60;
    if (totalRamGB <= 8) return 0.75;
    return platform === 'ios' ? 0.92 : 0.88;
  }
  // ≤4GB 0.50, 6-8GB 0.60, 12GB+ 0.70 (0.78 iOS, increased-memory entitlement): the shared share,
  // which the phone fit budget also scales by, so the picks never offer more than the loader gives.
  return phoneLoaderShare(totalRamGB, platform === 'ios' ? 'ios' : 'android');
}

/** Fraction at which we WARN (load allowed, perf may suffer). Below the budget. */
function modelWarningFraction(totalRamGB: number, platform: Plat = Platform.OS): number {
  if (totalRamGB <= 4) return 0.40;
  if (totalRamGB <= 8) return 0.50;
  return platform === 'ios' ? 0.66 : 0.60;
}

/** Hard budget in MB: the smaller of the fraction-of-RAM and (RAM minus reserve). */
export function modelMemoryBudgetMB(
  totalRamMB: number,
  platform: Plat = Platform.OS,
  policy: LoadPolicy = 'balanced',
): number {
  const totalRamGB = totalRamMB / 1024;
  const byFraction = totalRamMB * modelBudgetFraction(totalRamGB, platform, policy);
  const byReserve = totalRamMB - memoryReserveMB(policy);
  return Math.max(0, Math.min(byFraction, byReserve));
}

/** Warning threshold in MB (always ≤ the hard budget). */
export function modelWarningThresholdMB(totalRamMB: number, platform: Plat = Platform.OS): number {
  const totalRamGB = totalRamMB / 1024;
  const byFraction = totalRamMB * modelWarningFraction(totalRamGB, platform);
  return Math.min(byFraction, modelMemoryBudgetMB(totalRamMB, platform));
}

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
