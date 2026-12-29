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
    const overlapped = mixed || otherWorkStarted !== startedBefore;
    const share = overlapped ? undefined : processorShare(before, after);
    // The label shows nothing for both a share of 0 and a missed count: this line tells them apart.
    const counts = after.map(({ deviceName, type, ops }) =>
      `${deviceName}(${type}) ${before.find(device => device.deviceName === deviceName)?.ops ?? 'none'}->${ops ?? 'none'}`);
    logger.log(`[LLM] reply steps: ${counts.join(', ') || 'none'}; processor share ${share?.toFixed(4) ?? 'unknown'}${overlapped ? ' (other work ran beside it)' : ''}`);
    return share;
  };
}
