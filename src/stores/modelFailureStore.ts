import { create } from 'zustand';

/**
 * One uniform, dismissible surface for EVERY model failure (text / image / tts /
 * stt / embedding) — so failures never appear as flat chat messages, ad-hoc
 * alerts, or silent swallows. The model-failure handler is the only writer
 * (reportModelFailure); the ModelFailureCard is the only reader. Severity decides
 * the look: 'error' (a load/generation was blocked) vs 'warning' (a soft, non-
 * blocking degradation like enhancement skipped).
 */
export type ModelFailureType = 'text' | 'image' | 'video' | 'tts' | 'stt' | 'embedding';
/** Shown in the chat's media sheet; every other failure shows above the message box. */
export const isMediaFailure = (failure: { modelType: ModelFailureType }): boolean =>
  failure.modelType === 'image' || failure.modelType === 'video';
export type ModelFailureSeverity = 'error' | 'warning';

export interface ModelFailure {
  id: string;
  modelType: ModelFailureType;
  severity: ModelFailureSeverity;
  title: string;
  message: string;
  /** When set, the card shows a Retry button that runs this. */
  onRetry?: () => void;
  /** What to do instead, for a notice that is not an error. */
  action?: { label: string; onPress: () => void };
  /** Insufficient-memory failure → the card adds "close other apps to free RAM". */
  memoryPressure?: boolean;
  /** The failure came from the OVERRIDABLE memory gate (OverridableMemoryError) —
   *  the same discriminant the text path uses to offer "Load Anyway". Derived once
   *  in reportModelFailure from the error type, never re-sniffed from the message. */
  overridable?: boolean;
  /** When set (and `overridable`), the card shows a "Load Anyway" button that runs
   *  this — re-attempts the load forcing past the budget ({ override: true }). */
  onLoadAnyway?: () => void;
  /** Runs when the PERSON closes the card (not when code clears it after a retry), so the owner
   *  can let go of what the card was about. Without it, an interrupted video kept its job and the
   *  card came back on every launch, in whatever chat was open (hand test 2026-11-07). */
  onDismiss?: () => void;
  /** The chat it happened in: the card shows there only. None: it shows in every chat. A failed
   *  picture's card showed in the next image chat and read as if that picture failed (2026-12-20). */
  conversationId?: string | null;
  /** When it happened (the store sets it): a question asked later did not fail with it. */
  reportedAt?: number;
}

interface ModelFailureState {
  failures: ModelFailure[];
  /** Push a failure. It replaces the one of the same modelType in the same chat, so the card never
   *  stacks duplicates; another chat's failure of that type stays with its chat. */
  report: (failure: ModelFailure) => void;
  dismiss: (id: string) => void;
  clear: () => void;
}

export const useModelFailureStore = create<ModelFailureState>((set) => ({
  failures: [],
  report: (failure) =>
    set((s) => ({
      failures: [
        ...s.failures.filter((f) =>
          f.modelType !== failure.modelType || (f.conversationId ?? null) !== (failure.conversationId ?? null)),
        { reportedAt: Date.now(), ...failure },
      ],
    })),
  dismiss: (id) => set((s) => ({ failures: s.failures.filter((f) => f.id !== id) })),
  clear: () => set({ failures: [] }),
}));
