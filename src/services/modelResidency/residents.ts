/**
 * Residency budget constants + resident types.
 *
 * Extracted from index.ts (behavior-neutral) so the manager file stays within the
 * max-lines budget. These are the top-level constants, interfaces, and the pure
 * `stripUnload` projection the manager uses; moving them here changes no values and
 * no behavior — the manager imports them back unchanged.
 */
import type { Resident, ResidentType } from '@offgrid/models';

export type UnloadFn = () => Promise<void>;

/** Physical-budget floor for clean, pageable models; never force dirty loads past live RAM. */
export const MIN_BUDGET_MB = 1024;

export interface RegisteredResident extends Resident {
  unload: UnloadFn;
  /** Owner's veto: returns false when the model is in use right now (e.g. TTS is
   *  playing) so residency never evicts it mid-use. Absent → always evictable. */
  canEvict?: () => boolean;
}

export interface ResidentSpec {
  key: string;
  type: ResidentType;
  /** The specific downloaded-model id - keys the per-model session override memory.
   *  (`key` is only the slot/type, e.g. 'text', so it can't distinguish models.) */
  modelId?: string;
  sizeMB: number;
  pinned?: boolean;
  /** Owner's veto: returns false while the model is in use (e.g. TTS playing) so
   *  residency never evicts it mid-use. Absent → always evictable. */
  canEvict?: () => boolean;
  /**
   * Whether the model's weights occupy DIRTY (anonymous, jetsam-counted) memory -
   * the gap modeled as DATA, not a Platform/type branch in the budget.
   *  - false (default): mmap-backed GGUF (llama text / whisper). Weights are CLEAN,
   *    file-backed pages the OS pages freely; they do NOT pressure os_proc_available.
   *    Bounded by PHYSICAL RAM only - so an 8GB GGUF loads on a 12GB phone.
   *  - true: CoreML/ONNX image weights load into dirty/GPU memory that DOES count
   *    against the jetsam limit → also bounded by real free RAM (os_proc_available)
   *    so it never loads into swap.
   */
  dirtyMemory?: boolean;
  /** Judged on Android's own `MemAvailable` (hardware.getPictureMemoryGB). LiteRT chat models are: the usual
   *  figure refused Gemma 4 E4B on a OnePlus Nord 5 with 6.5 GB available, and it then ran in 5.1. */
  readsKernelMemory?: boolean;
  /** Free memory to leave on top of `sizeMB`, for a model measured to need less than the usual headroom. */
  reserveMB?: number;
  /**
   * The model runs fastest copied into dirty memory but loads mapped when a copy will not fit (an
   * Android chat model, whose weights llama.cpp repacks). Eviction makes room for the copy in real
   * free RAM when unloading our other models can. It is never refused on the budget: at worst every
   * other model is unloaded and it loads mapped. Only the shared fit rule's "Too big" refuses it.
   */
  prefersCopy?: boolean;
  /**
   * The model needs the app to itself: every other model it may unload is unloaded first, then it is
   * admitted on the process's headroom read after that (runsAloneFits). A phone video clip is one: its
   * peak is about 5 GB of the iPhone's 6 GB limit, so it never fits beside a chat model.
   */
  runsAlone?: boolean;
  /**
   * Unload every other model we may, even when the budget would hold them too. An Android video clip is one:
   * it runs for 6 to 35 minutes, and a chat model kept beside it on a 12 GB OnePlus Nord 5 left 0.8 GB free
   * and 5.8 GB in swap. The chat model loads again in seconds.
   */
  unloadsOthers?: boolean;
  /** A prefersCopy model that loads mapped from the start (it died loading as a copy before): it is
   *  still never refused on the budget, but no room is made for a copy. */
  startsMapped?: boolean;
}

export interface EnsureResult {
  loaded: boolean;
  evicted: string[];
}

export const stripUnload = ({
  unload: _unload,
  ...rest
}: RegisteredResident): Resident => rest;
