import { Platform } from 'react-native';
import { dirtyHeadroomMB } from '@offgrid/models';
import { hardwareService } from './hardware';
import { modelResidencyManager } from './modelResidency';
import { pictureFreeMemoryMB } from './pictureFreeMemory';

/**
 * An MNN picture's memory when the graphics chip draws it, as a multiple of its files: 3,729 MB for 1,255 MB
 * (Absolute Reality, 512x512, OnePlus Nord 5, 29 Dec 2026). The CPU needed 3,154 MB for the same picture,
 * which is the 2.5x the load gate asks for.
 */
const MNN_GPU_RAM_MULTIPLIER = 3;

async function hasRoomNow(model: { size: number }): Promise<boolean> {
  await hardwareService.refreshMemoryInfo();
  const needMB = (model.size * MNN_GPU_RAM_MULTIPLIER) / (1024 * 1024);
  const keepFreeMB = dirtyHeadroomMB(hardwareService.getTotalMemoryGB() * 1024, 'balanced', Platform.OS);
  return pictureFreeMemoryMB() - keepFreeMB >= needMB;
}

/**
 * There is room for the graphics chip to draw this picture, once the chat model has made way. Loading a picture
 * model unloads the chat model, but a picture model still loaded from the last picture skips that step: after a
 * chat in between, both were in memory and the CPU drew (15 s a step, not 3.6 s, OnePlus Nord 5, 29 Dec 2026).
 *
 * Without room the CPU draws: slower, but in the memory the load gate already checked, so Android does not close
 * the app halfway.
 */
export async function gpuHasRoomFor(model: { size: number }): Promise<boolean> {
  if (await hasRoomNow(model)) return true;
  return await modelResidencyManager.evictByKey('text') && hasRoomNow(model);
}
