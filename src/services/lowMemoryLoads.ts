/**
 * Which chat models load in low-memory mode from the start.
 *
 * A copied load (Android repacks the weights into memory) that kills the app was stopped by the OS
 * for memory. That model then always loads mapped, so nobody crashes twice on it.
 */
import { loadCrashGuard } from './loadCrashGuard';

const copies = loadCrashGuard('offgrid.llm.copiedLoadInFlight', 'offgrid.llm.lowMemoryModels');

/** True when this model died loading as a copy before, so it starts in low-memory mode. */
export async function startsInLowMemory(modelPath: string): Promise<boolean> {
  return (await copies.crashed()).includes(modelPath);
}

/** A copied load is about to start native init. */
export const copiedLoadStarted = copies.started;

/** Native init returned, loaded or failed: the app survived it. */
export const copiedLoadEnded = copies.ended;
