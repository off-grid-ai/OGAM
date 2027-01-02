import { Platform } from 'react-native';
import { clipChip, clipsInTime, turboClipMinutes as clipMinutes } from '@ogai/react-native';
import { hardwareService } from './hardware';
import { phoneFacts } from './ogaiEngine';
import { CATALOG, isVideoWeightAvailableOn, videoArchitecture, videoModelDefaults, videoPackError, videoPackForPhone, videoTakesStartImage, type ModelEntry } from '@offgrid/models';

/** Light and Turbo builds: offered on 11 GB+ phones, below the packs' desktop minimum. */
const LIGHT_BUILDS_ON_11GB = new Set([
  'off-grid-ai/Wan2.1-T2V-1.3B-GGUF-Q4',
  'off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4',
]);

const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';

const phoneChip = (os: string, chip: string) => ({ os: os === 'ios' ? 'ios' as const : 'android' as const, socModel: chip });

/** About how many minutes a Turbo clip with these settings takes on this phone, or undefined where nobody timed it. */
export function turboClipMinutes(
  weight: string,
  clip: { width: number; height: number; frames: number; steps: number },
  chip: string = hardwareService.chipName,
  os: string = Platform.OS,
): number | undefined {
  return /turbo/i.test(weight) ? clipMinutes(clip, phoneChip(os, chip)) : undefined;
}

/** Where this phone draws a clip with this model. */
export const clipDevice = (modelId: string): ReturnType<typeof clipChip> =>
  clipChip(modelId, phoneChip(Platform.OS, hardwareService.chipName), !!phoneFacts()?.opencl);

/** Turbo from 11 GB, below its own minimum: a 12 GB phone reports about 11. On iPhones (it runs on the GPU,
 *  jc-builds/Wan2.2-TI2V-5B-Turbo-iOS) and on the chips it was timed on. */
const turboOn11GB = (os: string, chip: string) => os === 'ios' || !!clipsInTime(phoneChip(os, chip));

/** Video packs a phone on this OS can download whole: listed, sized, with a weight this OS runs. */
export function completeVideoPacks(os: string = Platform.OS): ModelEntry[] {
  return CATALOG.filter(model =>
    model.kind === 'video' && model.availability !== 'coming_soon' &&
    !!model.minRamGb && !videoPackError(model.files) &&
    isVideoWeightAvailableOn(model.files.find(file => file.role === 'primary')?.name ?? '', os) &&
    // iOS holds Wan 2.2 only as Turbo: the 20-step builds with the full decoder did not fit there.
    !(os === 'ios' && /wan2[._]2/i.test(model.id) && !/turbo/i.test(model.id)) &&
    model.files.every(file => !!file.sizeBytes),
  ).map(videoPackForPhone);
}

/**
 * The video packs this phone can run. Empty means the phone cannot make videos itself, and they are
 * made on a paired computer instead.
 */
export function videoPacksForPhone(
  ramGB: number,
  os: string = Platform.OS,
  chip: string = hardwareService.chipName,
): ModelEntry[] {
  return completeVideoPacks(os).filter(model =>
    (model.minRamGb! <= ramGB ||
      (ramGB >= 11 && (LIGHT_BUILDS_ON_11GB.has(model.id) || (model.id === TURBO && turboOn11GB(os, chip))))) &&
    !slowVideoNote(model.id, os, chip),
  );
}

/** What a person reads before downloading a video model that is too slow here. Its download
 *  stays: the choice is theirs. */
export function slowVideoNote(
  modelId: string,
  os: string = Platform.OS,
  chip: string = hardwareService.chipName,
): string | undefined {
  if (modelId === TURBO || clipsInTime(phoneChip(os, chip)) !== 'turbo') return undefined;
  return 'Too slow for this phone: a clip takes an hour or more, or does not finish. Wan 2.2 Turbo takes 10 to 35 minutes.';
}

/**
 * The video model this phone should use by default, of those installed: Turbo first (fewest steps), then
 * one that also starts from a picture, then the first installed. The default follows the best one.
 */
export function bestInstalledVideoModel<T extends Pick<ModelEntry, 'id' | 'files'>>(installed: readonly T[]): T | undefined {
  const rank = (model: T) => {
    const weight = model.files.find(file => file.role === 'primary')?.name ?? '';
    if (/turbo/i.test(model.id)) return 0;
    return videoTakesStartImage(weight) ? 1 : 2;
  };
  return [...installed].sort((a, b) => rank(a) - rank(b))[0];
}

/**
 * The clip size a phone with `ramGB` renders a model at, when it cannot hold the model's trained size.
 * Turning Wan 2.1's or LingBot's trained 832x480 into pictures holds about 11 GB (videoDecodeMemoryMB, 28 Dec
 * 2026), more than a 16 GB phone has free, so it takes a 24 GB phone. On a 12 GB OnePlus Nord it ran out of
 * memory at the first step (2026-11-04). Smaller phones take 480x272: at 320x192 Wan 2.1 drew bands and neon
 * with every prompt and setting tried. A paired computer renders the full size.
 */
export function phoneVideoSize(weight: string, ramGB: number): { width: number; height: number } | undefined {
  const architecture = videoArchitecture(weight);
  if (architecture !== 'wan21' && architecture !== 'lingbot') return undefined;
  if (ramGB >= TRAINED_SIZE_MIN_RAM_GB) return undefined;
  // LingBot lists 16 GB; a phone below that only has it by its own choice.
  return architecture === 'lingbot' && ramGB < 15 ? { width: 320, height: 192 } : { width: 480, height: 272 };
}

/** A 24 GB phone reports a little less than 24. */
const TRAINED_SIZE_MIN_RAM_GB = 22;

/** The most steps a phone takes unless the person asks for more. A device fit, ours and not a publisher's
 *  value: Wan and LingBot publish 40 to 50, and one 320x192 clip already took a 12 GB phone 12m 49s at 20. */
const PHONE_STEPS_MAX = 20;

/** What a phone changes in a model's published settings: fewer steps, and a smaller size where it must. A
 *  few-step model (Turbo's 4) keeps its own. Sampler, guidance, shift and negative prompt stay published. */
export function phoneVideoFit(weight: string, ramGB: number): { steps: number; width?: number; height?: number } {
  return { steps: Math.min(videoModelDefaults(weight).steps, PHONE_STEPS_MAX), ...phoneVideoSize(weight, ramGB) };
}

/** The clip settings this app recommends for a model on this phone. */
export const phoneVideoRecommended = (weight: string, ramGB: number) => ({ ...videoModelDefaults(weight), ...phoneVideoFit(weight, ramGB) });

interface ClipWork { width: number; height: number; frames: number; steps: number }
/** How much drawing a clip is, to compare one with another. */
export const clipWork = ({ width, height, frames, steps }: ClipWork): number => width * height * frames * steps;

/** Whether a clip is more work here than the recommended one. */
export const isMoreThanRecommended = (weight: string, ramGB: number, clip: ClipWork): boolean =>
  clipWork(clip) > clipWork(phoneVideoRecommended(weight, ramGB));

/** Whether the person should hear how long a clip takes before it starts: more than twice the recommended work. */
export const isLongClipHere = (weight: string, ramGB: number, clip: ClipWork): boolean =>
  clipWork(clip) > 2 * clipWork(phoneVideoRecommended(weight, ramGB));

/** What a person sees on a clip this phone renders below its model's trained size. */
export const SMALLER_ON_PHONE_NOTE = 'Smaller to fit this phone. For sharper video, pair a computer or use a 24 GB phone.';
/** The same, in video settings, where the full size is one tap away. */
export const SMALLER_ON_PHONE_SETTING = 'Smaller to fit this phone. Full size may run out of memory.';

/** Whether a clip of this size renders below the size its model was trained at. */
export function isBelowTrainedSize(weight: string, size: { width: number; height: number }): boolean {
  const trained = videoModelDefaults(weight);
  return size.width * size.height < trained.width * trained.height;
}
