import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { whisperService } from '../services/whisperService';
import { languagesForTranscriptionModel, transcriptionResidentSizeMB } from '../services/whisperModels';
import { modelResidencyManager } from '../services/modelResidency';
import type { BackgroundDownloadInfo } from '../types';
import logger from '../utils/logger';
import { createHydrationGatedStorage } from '../utils/hydrationGatedStorage';
import { resolveLocale } from '@offgrid/i18n';
import { transcriptionLanguageFor } from '@offgrid/speech';
import { useLocaleStore } from './localeStore';
import { systemLanguages } from '../i18n/appLanguage';

/**
 * Outcome of a whisper load, so callers can tell WHY it didn't load:
 *  - 'loaded'  — resident and ready.
 *  - 'blocked' — skipped by the single-model rule (a heavier generation model owns
 *                RAM; the sidecar can't co-reside). Retryable by freeing that model.
 *  - 'error'   — a real load failure (missing/corrupt file, native error), nothing
 *                downloaded, OR a concurrent load is already in flight (its outcome is
 *                unknown here). Freeing other models will NOT help — do not evict. The
 *                conservative choice: a caller treats 'error' as "don't touch other
 *                models", which is safe for the in-flight case too (the running load
 *                resolves on its own).
 */
export type WhisperLoadResult = 'loaded' | 'blocked' | 'error';

interface WhisperState {
  // Active (selected) model ID
  downloadedModelId: string | null;
  // All models present on disk (multiple can be downloaded; one is active).
  presentModelIds: string[];
  /**
   * Per-model download progress (0..1). A model id is a key here only while it is
   * downloading; the key is removed on completion or failure. Tracking progress
   * per id (instead of a single downloadingId + downloadProgress) lets several
   * models download at once, each driving its own bar. The single-slot version
   * shared one progress value, so concurrent downloads made the bar jump between
   * them. Read with downloadProgressById[id] and "downloading" = id in the map.
   */
  downloadProgressById: Record<string, number>;
  isModelLoading: boolean;
  isModelLoaded: boolean;
  error: string | null;
  /** Language passed to every realtime and file transcription. Follows the app language until picked. */
  transcriptionLanguage: string;
  /**
   * True once the person picked a language in voice settings. Unset on installs from before speech
   * followed the app language: there a language other than the old 'en' default was a pick.
   */
  transcriptionLanguagePicked?: boolean;

  // Actions
  /** `underWay` (after a restart): native downloads of this model to follow. The model in use then stays the choice. */
  downloadModel: (modelId: string, underWay?: BackgroundDownloadInfo[]) => Promise<void>;
  cancelDownload: (modelId: string) => Promise<void>;
  /** Activate an already-downloaded model without re-downloading. */
  selectModel: (modelId: string) => Promise<void>;
  loadModel: () => Promise<WhisperLoadResult>;
  unloadModel: () => Promise<void>;
  deleteModel: () => Promise<void>;
  /** Delete a specific on-disk model (active or not). */
  deleteModelById: (modelId: string) => Promise<void>;
  /** Re-probe which models are present on disk. */
  refreshPresentModels: () => Promise<void>;
  clearError: () => void;
  /** The person's own pick in voice settings: it wins over the app language from now on. */
  setTranscriptionLanguage: (language: string) => void;
  /** Follow the app language (unless picked) within what the active model accepts. */
  syncTranscriptionLanguage: () => void;
}

type PersistedWhisperState = Pick<WhisperState, 'downloadedModelId' | 'transcriptionLanguage' | 'transcriptionLanguagePicked'>;

/** The app language: the Settings → Language pick, else the phone's language, else English. */
const appLanguageCode = (): string => resolveLocale(systemLanguages(), useLocaleStore.getState().picked).code;

type SetState = (partial: Partial<WhisperState> | ((s: WhisperState) => Partial<WhisperState>)) => void;

/** Set one model's in-flight progress without disturbing other concurrent downloads. */
function setProgress(set: SetState, modelId: string, progress: number): void {
  set((s) => ({ downloadProgressById: { ...s.downloadProgressById, [modelId]: progress } }));
}

/** Remove one model's progress entry (download finished or failed). */
function clearProgress(set: SetState, modelId: string): void {
  set((s) => {
    if (!(modelId in s.downloadProgressById)) return {};
    const next = { ...s.downloadProgressById };
    delete next[modelId];
    return { downloadProgressById: next };
  });
}

const whisperStorage = createHydrationGatedStorage<PersistedWhisperState>();

export const useWhisperStore = create<WhisperState>()(
  persist(
    (set, get) => ({
      downloadedModelId: null,
      presentModelIds: [],
      downloadProgressById: {},
      isModelLoading: false,
      isModelLoaded: false,
      error: null,
      transcriptionLanguage: 'en',

      downloadModel: async (modelId: string, underWay?: BackgroundDownloadInfo[]) => {
        setProgress(set, modelId, 0);
        set({ error: null });

        try {
          await whisperService.downloadModel(modelId, (progress) => {
            setProgress(set, modelId, progress);
          }, underWay);

          const downloadedPath = whisperService.getModelPath(modelId);
          const keepsChoice = !!underWay && !!get().downloadedModelId;
          set((s) => ({
            // Download selects the model but does not load it. If a different
            // context is resident, do not project that old context as ready.
            ...(keepsChoice ? {} : { downloadedModelId: modelId, isModelLoaded: whisperService.getLoadedModelPath() === downloadedPath }),
            presentModelIds: s.presentModelIds.includes(modelId) ? s.presentModelIds : [...s.presentModelIds, modelId],
          }));

          // Do NOT load resident on download (DEV-B1 #1). A download only puts the file on
          // disk; loading is a separate concern owned by the transcribe path. Whisper is loaded
          // on demand by startRecording (ensureWhisperForTranscription) and warmed fits-gated at
          // launch by modelPreloader.preloadStt — matching the deferred-loading model every other
          // model follows. Auto-loading here left a phantom ~1.5GB STT resident the user never
          // used, which makeRoomFor then counted against a heavier text load → thrash/OOM.
        } catch (error) {
          // A user-initiated cancel rejects with a marked error — don't show it as
          // a failure on the model row, just let the finally clear its progress.
          if (!(error as { cancelled?: boolean })?.cancelled) {
            set({ error: error instanceof Error ? error.message : 'Download failed' });
          }
        } finally {
          // Clear this model's progress entry, even if auto-load hangs/fails —
          // the file is already on disk by this point. Other in-flight downloads
          // keep their own entries.
          clearProgress(set, modelId);
        }
      },

      cancelDownload: async (modelId: string) => {
        try {
          await whisperService.deleteModel(modelId);
        } finally {
          clearProgress(set, modelId);
        }
      },

      loadModel: async (): Promise<WhisperLoadResult> => {
        const { downloadedModelId, isModelLoading } = get();
        if (!downloadedModelId) {
          set({ error: 'No model downloaded' });
          return 'error';
        }

        // Prevent multiple simultaneous load attempts
        if (isModelLoading) {
          const selectedPath = whisperService.getModelPath(downloadedModelId);
          return whisperService.getLoadedModelPath() === selectedPath ? 'loaded' : 'error';
        }

        set({ isModelLoading: true, error: null });

        try {
          const modelPath = whisperService.getModelPath(downloadedModelId);
          const sizeMB = transcriptionResidentSizeMB(downloadedModelId);
          // Load through the residency manager's global lock so STT never loads
          // alongside another model. Make room for it first (evict to budget),
          // then register so future loads can evict it.
          //
          // CRITICAL: honor the `fits` verdict. STT is a SIDECAR — if a heavier
          // generation model owns memory, makeRoomFor returns fits=false WITHOUT
          // evicting it (the sidecar rule won't kick out an 8.5GB model for a 142MB
          // sidecar). We MUST NOT load anyway: doing so put whisper + the text model
          // co-resident and OOM'd the app. STT stays out. When a voice turn needs to
          // transcribe RIGHT NOW, the caller frees the generation model first (see
          // ensureWhisperForTranscription in ChatInput/Voice) — we do not override
          // the sidecar rule here.
          const loaded = await modelResidencyManager.runExclusive('load:whisper', async () => {
            if (sizeMB === 0) {
              // The phone's own recognizer holds none of our memory: nothing has to make room.
              await whisperService.loadModel(modelPath);
              modelResidencyManager.release('whisper');
              return true;
            }
            const { fits } = await modelResidencyManager.makeRoomFor({ key: 'whisper', type: 'whisper', sizeMB });
            if (!fits) {
              logger.log('[Whisper] Skipping load — no room alongside the active model (single-model rule)');
              return false;
            }
            await whisperService.loadModel(modelPath);
            modelResidencyManager.register(
              { key: 'whisper', type: 'whisper', sizeMB },
              () => get().unloadModel(),
            );
            return true;
          });
          const selectedModelIsLoaded = loaded &&
            get().downloadedModelId === downloadedModelId &&
            whisperService.getLoadedModelPath() === modelPath;
          set({ isModelLoaded: selectedModelIsLoaded, isModelLoading: false, error: null });
          // loaded=false means the single-model rule blocked it (not a failure) —
          // report 'blocked' so a caller can free the resident model and retry.
          if (selectedModelIsLoaded) return 'loaded';
          return loaded ? 'error' : 'blocked';
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : 'Failed to load model';
          // If the model file is missing or corrupted, clear the downloaded state
          // so the user is prompted to re-download instead of repeatedly crashing
          const isFileError = errorMsg.includes('not found') || errorMsg.includes('corrupted') || errorMsg.includes('too small');
          set({
            isModelLoaded: false,
            isModelLoading: false,
            downloadedModelId: isFileError ? null : downloadedModelId,
            error: errorMsg,
          });
          return 'error';
        }
      },

      unloadModel: async () => {
        try {
          await whisperService.unloadModel();
          set({ isModelLoaded: false });
        } catch (error) {
          set({
            error: error instanceof Error ? error.message : 'Failed to unload model',
          });
        }
      },

      deleteModel: async () => {
        const { downloadedModelId } = get();
        if (!downloadedModelId) return;

        try {
          // Unload first
          await whisperService.unloadModel();
          // Then delete
          await whisperService.deleteModel(downloadedModelId);
          set({
            downloadedModelId: null,
            isModelLoaded: false,
          });
        } catch (error) {
          set({
            error: error instanceof Error ? error.message : 'Failed to delete model',
          });
        }
      },

      selectModel: async (modelId: string) => {
        const modelPath = whisperService.getModelPath(modelId);
        const selectedModelIsLoaded = whisperService.getLoadedModelPath() === modelPath;
        if (get().downloadedModelId === modelId && selectedModelIsLoaded) {
          set({ isModelLoaded: true, error: null });
          return;
        }
        set({ downloadedModelId: modelId, isModelLoaded: selectedModelIsLoaded, error: null });
        await get().loadModel();
      },

      deleteModelById: async (modelId: string) => {
        try {
          if (get().downloadedModelId === modelId) await whisperService.unloadModel();
          await whisperService.deleteModel(modelId);
          set((s) => ({
            presentModelIds: s.presentModelIds.filter((id) => id !== modelId),
            ...(s.downloadedModelId === modelId ? { downloadedModelId: null, isModelLoaded: false } : {}),
          }));
        } catch (error) {
          set({ error: error instanceof Error ? error.message : 'Failed to delete model' });
        }
      },

      refreshPresentModels: async () => {
        const present = (await whisperService.listDownloadedModels())
          .map(model => model.modelId);
        // Reconcile the active pointer against disk too. Deleting from the
        // Download Manager goes through whisperService directly (bypassing this
        // store), so downloadedModelId can point at a model whose file is gone —
        // which left the Home banner showing a deleted model. Check the active
        // model's own file (works for custom HF ids, not just the catalogue).
        const activeId = get().downloadedModelId;
        const activeOnDisk = activeId ? await whisperService.isModelDownloaded(activeId) : true;
        set({
          presentModelIds: present,
          ...(activeId && !activeOnDisk ? { downloadedModelId: null, isModelLoaded: false } : {}),
        });
      },

      clearError: () => {
        set({ error: null });
      },

      setTranscriptionLanguage: (transcriptionLanguage: string) => {
        set({ transcriptionLanguage, transcriptionLanguagePicked: true });
      },

      syncTranscriptionLanguage: () => {
        // Before the saved settings load, "picked" is unknown: writing a guess here would replace the
        // saved pick. The sync runs again when loading finishes.
        if (!useWhisperStore.persist.hasHydrated()) return;
        const { transcriptionLanguage, transcriptionLanguagePicked, downloadedModelId } = get();
        const picked = transcriptionLanguagePicked ?? transcriptionLanguage !== 'en';
        const next = transcriptionLanguageFor(
          appLanguageCode(),
          languagesForTranscriptionModel(downloadedModelId),
          picked ? transcriptionLanguage : null,
        );
        // Record whether it was a pick. Left unset, a language that only followed the app (German) read as
        // a pick by the old-install rule, and speech stayed German after the app went back to English.
        if (next !== transcriptionLanguage || transcriptionLanguagePicked !== picked) {
          set({ transcriptionLanguage: next, transcriptionLanguagePicked: picked });
        }
      },
    }),
    {
      name: 'local-llm-whisper-storage',
      storage: whisperStorage.storage,
      onRehydrateStorage: whisperStorage.onRehydrateStorage(),
      merge: whisperStorage.merge<WhisperState>(),
      partialize: (state): PersistedWhisperState => ({
        downloadedModelId: state.downloadedModelId,
        transcriptionLanguage: state.transcriptionLanguage,
        transcriptionLanguagePicked: state.transcriptionLanguagePicked,
      }),
    }
  )
);
whisperStorage.attach(useWhisperStore);

// Dictation follows the app language: when it changes, when the saved state lands, and when the active
// model changes what it accepts.
useLocaleStore.subscribe(() => useWhisperStore.getState().syncTranscriptionLanguage());
useWhisperStore.persist.onFinishHydration(() => useWhisperStore.getState().syncTranscriptionLanguage());
useWhisperStore.subscribe((state, previous) => {
  if (state.downloadedModelId !== previous.downloadedModelId) state.syncTranscriptionLanguage();
});
