import { gpuHasRoomToDraw } from '@ogai/react-native';
import { hardwareService } from './hardware';
import { modelResidencyManager } from './modelResidency';
import { pictureFreeMemoryMB } from './pictureFreeMemory';

async function hasRoomNow(model: { size: number }): Promise<boolean> {
  await hardwareService.refreshMemoryInfo();
  return gpuHasRoomToDraw(model.size, {
    totalMB: () => hardwareService.getTotalMemoryGB() * 1024,
    freeMB: () => ({ system: hardwareService.getAvailableMemoryGB() * 1024, kernel: pictureFreeMemoryMB() }),
  });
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
