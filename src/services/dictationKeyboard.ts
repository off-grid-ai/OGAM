// The system dictation keyboard (Android): it records, this task turns the recording into text with
// the app's own transcription (the model on this phone, or the computer you chose for transcription)
// and hands the words back to the keyboard. Registered as a headless task so it runs with the app
// closed. Nothing is kept: the keyboard deletes the recording once the words are back.

import { NativeModules } from 'react-native';
import { whisperService } from './whisperService';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { useWhisperStore } from '../stores/whisperStore';
import { activeModelService } from './activeModelService';
import { ensureWhisperForTranscription } from './ensureWhisperForTranscription';
import logger from '../utils/logger';

export const DICTATION_TASK = 'OffGridDictation';

interface DictationKeyboardNative {
  deliver(path: string, text: string): void;
  fail(path: string, message: string): void;
  needsModel(path: string): void;
  partial(path: string, text: string): void;
}

type Persisted = {
  persist?: { hasHydrated(): boolean; onFinishHydration(listener: () => void): () => void };
};

/** How long a cold start may take to read saved settings before the keyboard is told it failed. */
const HYDRATION_WAIT_MS = 15_000;

/**
 * A store read straight after a cold start is still loading from disk; wait for it. A store that
 * never loads rejects after a while, so the keyboard leaves "Writing…" and the recording is deleted.
 */
function hydrated(store: Persisted): Promise<void> {
  const persist = store.persist;
  if (!persist || persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error('Saved settings did not load'));
    }, HYDRATION_WAIT_MS);
    const stop = persist.onFinishHydration(() => {
      clearTimeout(timer);
      stop();
      resolve();
    });
  });
}

/** The language picked for transcription (or auto-detect), the same one chat dictation uses. */
const language = () => ({ language: useWhisperStore.getState().transcriptionLanguage });

/**
 * A recording on its way: what was said so far, shown beside the mic while the person talks. A
 * preview never reports a missing model or a failure; the full recording does that when it ends.
 */
async function transcribeLive(keyboard: DictationKeyboardNative, path: string): Promise<void> {
  let text = '';
  try {
    if (await transcriberReady()) text = await whisperService.transcribeFile(`file://${path}`, language());
  } catch (error) {
    logger.warn('[Dictation] live preview failed', error);
  }
  keyboard.partial(path, text);
}

/** The computer chosen for transcription, or the model on this phone, loaded now if it is not. */
async function transcriberReady(): Promise<boolean> {
  const remote = useRemoteServerStore.getState().getActiveRemoteMediaServer('transcription');
  if (remote?.mediaModels?.transcription) return true;
  const { downloadedModelId } = useWhisperStore.getState();
  return ensureWhisperForTranscription({
    isSelectedModelLoaded: () =>
      !!downloadedModelId &&
      whisperService.getLoadedModelPath() === whisperService.getModelPath(downloadedModelId),
    hasDownloadedModel: () => !!downloadedModelId,
    loadWhisper: () => useWhisperStore.getState().loadModel(),
    freeGenerationModels: () => activeModelService.unloadAllModels(true).then(() => {}),
  });
}

export async function transcribeDictation({ path, live }: { path: string; live?: boolean }): Promise<void> {
  const keyboard = NativeModules.DictationKeyboard as DictationKeyboardNative | undefined;
  if (!keyboard) return;
  try {
    await Promise.all([
      hydrated(useRemoteServerStore as unknown as Persisted),
      hydrated(useWhisperStore as unknown as Persisted),
    ]);
  } catch (error) {
    logger.warn('[Dictation] settings did not load', error);
    if (live) keyboard.partial(path, '');
    else keyboard.fail(path, 'Could not write that down. Try again.');
    return;
  }
  if (live) {
    await transcribeLive(keyboard, path);
    return;
  }
  try {
    if (!(await transcriberReady())) {
      keyboard.needsModel(path);
      return;
    }
    keyboard.deliver(path, await whisperService.transcribeFile(`file://${path}`, language()));
  } catch (error) {
    logger.warn('[Dictation] transcription failed', error);
    keyboard.fail(path, 'Could not write that down. Try again.');
  }
}
