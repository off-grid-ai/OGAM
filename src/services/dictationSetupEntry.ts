// The dictation keyboard (Android) cannot ask for the microphone or show a model list itself: when one
// is missing it says so and, on a tap, opens the app here. offgrid://dictation/mic asks for the
// microphone; offgrid://dictation/model opens Models on the Transcription tab.

import { Linking } from 'react-native';
import { allowPermission } from './osPermissions';
import logger from '../utils/logger';

const SETUP_URL = /^offgrid:\/\/dictation\/(mic|model)\b/;

interface SetupNavigator {
  isReady(): boolean;
  navigate(name: string, params?: object): void;
}

export type DictationSetupStep = 'mic' | 'model';

/** The step a link asks for, or null when it is not a dictation setup link. */
export function dictationSetupStep(url: string | null | undefined): DictationSetupStep | null {
  const match = url ? SETUP_URL.exec(url) : null;
  return match ? (match[1] as DictationSetupStep) : null;
}

/** Watch for the keyboard's setup links, on start and while the app runs. */
export function startDictationSetupEntry(navigator: SetupNavigator): () => void {
  const run = (url: string | null): void => {
    const step = dictationSetupStep(url);
    if (step === 'mic') {
      allowPermission('microphone').catch(cause => logger.warn('[Dictation] could not ask for the microphone', cause));
      return;
    }
    if (step === 'model') openModels(0);
  };
  // Opened from cold, the screens mount a moment after the link arrives.
  const openModels = (tries: number): void => {
    if (navigator.isReady()) navigator.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'transcription' } });
    else if (tries < 40) setTimeout(() => openModels(tries + 1), 250);
  };
  const sub = Linking.addEventListener('url', ({ url }) => run(url));
  Linking.getInitialURL()
    .then(run)
    .catch(() => undefined);
  return () => sub.remove();
}
