/**
 * The phone's own voice and speech recognition (Android's and Apple's), as the app sees them.
 *
 * Nothing to download, and nothing leaves the phone: the native side offers offline voices and
 * on-device recognition only. An app build without the native module simply does not have either.
 */
import { NativeEventEmitter, NativeModules } from 'react-native';
import { create } from 'zustand';
import logger from '../utils/logger';

export interface SystemVoice {
  id: string;
  /** iPhone voices have names ("Samantha"); Android's do not. */
  name?: string;
  /** BCP 47, "en-US". */
  language: string;
  /** The language in the person's own words, "English (United States)". */
  languageLabel: string;
  gender?: string;
  isDefault: boolean;
}

export interface SystemSpeechEvent {
  type: 'start' | 'range' | 'done' | 'error';
  /** The id its text was queued with. */
  id: string;
  /** For `range`: how many characters of the text came before the word now being said. */
  value: number;
}

interface NativeSystemSpeech {
  voices(): Promise<SystemVoice[]>;
  speak(id: string, text: string, voiceId: string | null, speed: number): void;
  stopSpeaking(): void;
  canRecognize(): Promise<boolean>;
  transcribe(path: string, language: string): Promise<string>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

const native = (): NativeSystemSpeech | undefined =>
  NativeModules.SystemSpeechModule as NativeSystemSpeech | undefined;

function required(): NativeSystemSpeech {
  const module = native();
  if (!module) throw new Error('This version of the app cannot use the phone’s own speech');
  return module;
}

export const systemSpeech = {
  isSupported: (): boolean => !!native(),
  voices: (): Promise<SystemVoice[]> => native()?.voices() ?? Promise.resolve([]),
  /** Say `text` after whatever is already queued. */
  speak: (id: string, text: string, options: { voiceId?: string; speed: number }): void =>
    required().speak(id, text, options.voiceId ?? null, options.speed),
  stopSpeaking: (): void => native()?.stopSpeaking(),
  transcribe: (path: string, language: string): Promise<string> => required().transcribe(path, language),
  subscribe(listener: (event: SystemSpeechEvent) => void): () => void {
    const module = native();
    if (!module) return () => undefined;
    const subscription = new NativeEventEmitter(module).addListener(
      'SystemSpeechEvent',
      event => listener(event as SystemSpeechEvent),
    );
    return () => subscription.remove();
  },
};

/** Whether this phone turns speech into text by itself. Asked of the phone once, on first use. */
export const useSystemRecognition = create<{ available: boolean }>(() => ({ available: false }));

let asked: Promise<boolean> | null = null;

export function checkSystemRecognition(): Promise<boolean> {
  asked ??= (native()?.canRecognize() ?? Promise.resolve(false))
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
