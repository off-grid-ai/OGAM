// The system dictation keyboard (Android): it records, this task turns the recording into text with
// the app's own transcription (the model on this phone, or the computer you chose for transcription)
// and hands the words back to the keyboard. Registered as a headless task so it runs with the app
// closed. Nothing is kept: the keyboard deletes the recording once the words are back.

import { NativeModules } from 'react-native';
import { whisperService } from './whisperService';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { useWhisperStore } from '../stores/whisperStore';
import { activeModelService } from './activeModelService';
import { ensureWhisperForTranscription } from '../components/ChatInput/ensureWhisperForTranscription';
import logger from '../utils/logger';

export const DICTATION_TASK = 'OffGridDictation';

interface DictationKeyboardNative {
  deliver(path: string, text: string): void;
  fail(path: string, message: string): void;
}

type Persisted = {
  persist?: { hasHydrated(): boolean; onFinishHydration(listener: () => void): () => void };
};

/** A store read straight after a cold start is still loading from disk; wait for it. */
function hydrated(store: Persisted): Promise<void> {
  const persist = store.persist;
  if (!persist || persist.hasHydrated()) return Promise.resolve();
  return new Promise(resolve => {
    const stop = persist.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
}

export async function transcribeDictation({ path }: { path: string }): Promise<void> {
  const keyboard = NativeModules.DictationKeyboard as DictationKeyboardNative | undefined;
  if (!keyboard) return;
  try {
    await Promise.all([
      hydrated(useRemoteServerStore as unknown as Persisted),
      hydrated(useWhisperStore as unknown as Persisted),
    ]);
    const remote = useRemoteServerStore.getState().getActiveRemoteMediaServer('transcription');
    if (!remote?.mediaModels?.transcription) {
      const { downloadedModelId } = useWhisperStore.getState();
      const ready = await ensureWhisperForTranscription({
        isSelectedModelLoaded: () =>
          !!downloadedModelId &&
          whisperService.getLoadedModelPath() === whisperService.getModelPath(downloadedModelId),
        hasDownloadedModel: () => !!downloadedModelId,
        loadWhisper: () => useWhisperStore.getState().loadModel(),
        freeGenerationModels: () => activeModelService.unloadAllModels(true).then(() => {}),
      });
      if (!ready) {
        keyboard.fail(path, 'Open Off Grid AI and choose a transcription model first.');
        return;
      }
    }
    keyboard.deliver(path, await whisperService.transcribeFile(`file://${path}`));
  } catch (error) {
    logger.warn('[Dictation] transcription failed', error);
    keyboard.fail(path, 'Could not write that down. Try again.');
  }
}
