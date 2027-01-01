/** A model in memory as this app keeps it: OGAI-E's own facts about it, plus how to let it go. */
import type { ModelNeed, Resident } from '@ogai/react-native';

export type UnloadFn = () => Promise<void>;

export interface RegisteredResident extends Resident {
  unload: UnloadFn;
  /** False while the model is in use (a voice that is speaking): it is not unloaded then. Absent: always idle. */
  canEvict?: () => boolean;
}

/** A model about to load. What each field asks for is OGAI-E's ModelNeed. `modelId` keys "Load Anyway". */
export type ResidentSpec = ModelNeed & Pick<RegisteredResident, 'pinned' | 'canEvict'>;

export interface EnsureResult {
  loaded: boolean;
  evicted: string[];
}

export const stripUnload = ({ unload: _unload, ...rest }: RegisteredResident): Resident => rest;
