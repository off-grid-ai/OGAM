import { activeModelService } from './activeModelService';

/** What a picture or clip says from the tap on "Free memory & retry" until the models have gone. */
export const FREEING_MEMORY = 'Freeing memory...';

/** The least time it stays up: long enough to read, and for the OS to take the memory back. */
const FREE_MEMORY_MIN_MS = 800;

/** "Free memory & retry": every model of this app goes before the picture or clip is tried again. */
export async function freeMemoryForRetry(): Promise<void> {
  await Promise.all([
    activeModelService.ejectAll().catch(() => undefined),
    new Promise<void>(resolve => setTimeout(resolve, FREE_MEMORY_MIN_MS)),
  ]);
}
