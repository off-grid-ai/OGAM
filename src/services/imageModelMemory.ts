/**
 * Whether an image model suits this phone's memory. The Image tab, its picks, Auto Setup, the chat's
 * model sheet and the load gate all ask here, so the app never recommends a model it then refuses.
 *
 * Google Play rejected 0.0.130 for this: a 4 GB phone was offered Chillout Mix as a best fit by its
 * 1.1 GB file, and the load gate then refused the 2.6 GB it needs to run, every time.
 *
 * Core ML is left out: its Neural Engine footprint is far below this estimate on a small iPhone.
 */
import { Platform } from 'react-native';
import { dirtyHeadroomMB } from '@offgrid/models';
import { hardwareService } from './hardware';
import { computeBudgetMB } from './modelResidency/budget';
import { memoryReserveMB } from './memoryBudget';

interface SizedImageModel { size: number; backend?: string }

/** The memory the model needs while it runs, in MB: the load gate's own estimate. */
export function imageModelNeedMB(model: SizedImageModel): number {
  return Math.round((hardwareService.estimateImageModelRam(model) || 0) / (1024 * 1024));
}

/** The same need as a person reads it: "2.6 GB". */
export function imageModelNeedLabel(model: SizedImageModel): string {
  return `${(imageModelNeedMB(model) / 1024).toFixed(1)} GB`;
}

/** The load gate can admit this model on this phone once enough memory is free. */
export function imageModelFitsPhone(model: SizedImageModel, ramGB: number = hardwareService.getTotalMemoryGB()): boolean {
  return model.backend === 'coreml' || imageModelNeedMB(model) <= computeBudgetMB(ramGB * 1024);
}

/** The model needs more than the phone has once Android keeps its own share: freeing memory cannot
 *  help, and forcing the load only gets the app killed. */
export function imageModelExceedsPhone(model: SizedImageModel, ramGB: number = hardwareService.getTotalMemoryGB()): boolean {
  return model.backend !== 'coreml' && imageModelNeedMB(model) > ramGB * 1024 - memoryReserveMB();
}

/**
 * An MNN picture's memory when the graphics chip draws it, as a multiple of its files: 3,729 MB for 1,255 MB
 * (Absolute Reality, 512x512, OnePlus Nord 5, 29 Dec 2026). The CPU needed 3,154 MB for the same picture,
 * which is the 2.5x the load gate asks for.
 */
const MNN_GPU_RAM_MULTIPLIER = 3;

/**
 * There is room now for the graphics chip to draw this picture. Without it the CPU draws: slower, but in the
 * memory the load gate already checked, so Android does not close the app halfway.
 */
export async function gpuHasRoomFor(model: SizedImageModel): Promise<boolean> {
  await hardwareService.refreshMemoryInfo();
  const needMB = (model.size * MNN_GPU_RAM_MULTIPLIER) / (1024 * 1024);
  const keepFreeMB = dirtyHeadroomMB(hardwareService.getTotalMemoryGB() * 1024, 'balanced', Platform.OS);
  return hardwareService.getAvailableMemoryGB() * 1024 - keepFreeMB >= needMB;
}
