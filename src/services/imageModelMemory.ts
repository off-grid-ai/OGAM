/**
 * Whether an image model suits this phone's memory. The Image tab, its picks, Auto Setup, the chat's
 * model sheet and the load gate all ask here, so the app never recommends a model it then refuses.
 *
 * Google Play rejected 0.0.130 for this: a 4 GB phone was offered Chillout Mix as a best fit by its
 * 1.1 GB file, and the load gate then refused the 2.6 GB it needs to run, every time.
 *
 * It happened again by free memory (Dec 2026): phones were judged by their total memory, and Core ML not at
 * all, while the gate reads what is free. In 14 days 196 people were refused, and 137 of them had
 * downloaded an image model.
 * OGAI-E says what a model needs (pictureMemory) and what it is given (pictureRoom), so a new measured
 * number changes the picks, the download warning and the gate together.
 */
import { Platform } from 'react-native';
import { hardwareService } from './hardware';
import { modelResidencyManager } from './modelResidency';
import { memoryReserveMB, pictureMemory } from '@ogai/react-native';

/** `id` finds the numbers measured for a Core ML model. */
interface SizedImageModel { id?: string; size: number; backend?: string }

const memoryOf = ({ id, size, backend }: SizedImageModel) => pictureMemory(
  { id, bytes: size || 0, runtime: backend === 'sd' ? 'sd.cpp' : undefined }, hardwareService.getTotalMemoryGB() * 1024,
);

/** The memory the model needs while it runs, in MB: the load gate's own estimate. */
export function imageModelNeedMB(model: SizedImageModel): number {
  return Math.round(memoryOf(model).needMB);
}

/** The free memory the gate leaves on top of the need, where a measurement set it; otherwise the gate's usual. */
export function imageModelReserveMB(model: SizedImageModel): number | undefined {
  return memoryOf(model).reserveMB;
}

/** A model to recommend here, apart from its fit: not one that is slower and larger on this phone than its twin. */
export function isImageModelWorthPicking(model: SizedImageModel): boolean {
  return !memoryOf(model).slowerBuild;
}

/** The same need as a person reads it: "2.6 GB". */
export function imageModelNeedLabel(model: SizedImageModel): string {
  return `${(imageModelNeedMB(model) / 1024).toFixed(1)} GB`;
}

/** [total GB, free GB]: the median free memory phones report with none of our models loaded (app analytics,
 *  0.0.136, 14 days to 29 Dec 2026). The 4 GB Android figure is an estimate: too few of them report. */
const TYPICAL_FREE_GB: Record<'ios' | 'android', readonly (readonly [number, number])[]> = {
  android: [[4, 1.7], [5, 1.9], [6, 2.2], [7, 2.8], [8, 3.2], [11, 4.3], [15, 6.4]],
  ios: [[4, 1.1], [6, 2.2], [7, 2.8], [8, 2.9], [11, 4.8]],
};

/** The free memory a phone of this size usually has: between two measured sizes, a straight line. */
function typicalFreeGB(ramGB: number): number {
  const points = TYPICAL_FREE_GB[Platform.OS === 'ios' ? 'ios' : 'android'];
  const above = points.findIndex(([total]) => total >= ramGB);
  if (above <= 0) {
    const [total, free] = above === 0 ? points[0] : points[points.length - 1];
    return ramGB * (free / total);
  }
  const [fromTotal, fromFree] = points[above - 1];
  const [toTotal, toFree] = points[above];
  return fromFree + (toFree - fromFree) * ((ramGB - fromTotal) / (toTotal - fromTotal));
}

function imageBudget(model: SizedImageModel, ramGB: number) {
  return modelResidencyManager.imageBudget(ramGB * 1024, typicalFreeGB(ramGB) * 1024, imageModelReserveMB(model));
}

/** The free memory this model needs before the gate admits it, and what this phone has: "3.8", "2.8" (GB). */
export function imageModelFreeMemory(model: SizedImageModel, ramGB: number = hardwareService.getTotalMemoryGB()): { needsGB: string; hasGB: string } {
  const { budgetMB, freeMB } = imageBudget(model, ramGB);
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  return { needsGB: gb(imageModelNeedMB(model) + freeMB - budgetMB), hasGB: gb(freeMB) };
}

/** The load gate would admit this model at the free memory this phone usually has (or has now). */
export function imageModelFitsPhone(model: SizedImageModel, ramGB: number = hardwareService.getTotalMemoryGB()): boolean {
  return imageModelNeedMB(model) <= imageBudget(model, ramGB).budgetMB;
}

/** The model needs more than the phone has once Android keeps its own share: freeing memory cannot
 *  help, and forcing the load only gets the app killed. */
export function imageModelExceedsPhone(model: SizedImageModel, ramGB: number = hardwareService.getTotalMemoryGB()): boolean {
  return model.backend !== 'coreml' && imageModelNeedMB(model) > ramGB * 1024 - memoryReserveMB();
}
