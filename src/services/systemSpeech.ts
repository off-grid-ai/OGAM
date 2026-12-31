/** Whether this phone turns speech into text by itself, with OGAI-E's SDK. */
import { create } from 'zustand';
import { phoneSpeech } from '@ogai/react-native';
import logger from '../utils/logger';

export const useSystemRecognition = create<{ available: boolean }>(() => ({ available: false }));

let asked: Promise<boolean> | null = null;

/** Asked of the phone once, on first use. */
export function checkSystemRecognition(): Promise<boolean> {
  asked ??= phoneSpeech
    .canTranscribe()
    .catch(error => {
      logger.warn('[SystemSpeech] the phone did not say whether it can recognize speech', error);
      return false;
    })
    .then(available => {
      useSystemRecognition.setState({ available });
      return available;
    });
  return asked;
}
