// How much of a GPU or NPU reply the processor did, from the heavy steps the engine counts per device.
import { getBackendDevicesInfo } from 'llama.rn';
import { processorShare, type DeviceSteps } from '@offgrid/models';
import logger from '../utils/logger';

// The counts are for the whole app, so work beside a reply (searching documents, transcribing) would look like its own.
let otherWorkRunning = 0;
let otherWorkStarted = 0;

/** Run engine work that is not a chat reply. A reply it overlaps gives no share rather than a wrong one. */
export async function besideReplies<T>(work: () => Promise<T>): Promise<T> {
  otherWorkRunning++;
  otherWorkStarted++;
  try {
    return await work();
  } finally {
    otherWorkRunning--;
  }
}

async function readSteps(): Promise<DeviceSteps[]> {
  try {
    return await getBackendDevicesInfo();
  } catch (error) {
    logger.warn(`[LLM] The engine's step counts are unavailable: ${String(error)}`);
    return [];
  }
}

/** Call as a reply starts; the function it returns gives the processor's share (0 to 1) once the reply ends. */
export async function startReplySteps(): Promise<() => Promise<number | undefined>> {
  const mixed = otherWorkRunning > 0;
  const startedBefore = otherWorkStarted;
  const before = await readSteps();
  return async () => {
    const after = await readSteps();
    return mixed || otherWorkStarted !== startedBefore ? undefined : processorShare(before, after);
  };
}
