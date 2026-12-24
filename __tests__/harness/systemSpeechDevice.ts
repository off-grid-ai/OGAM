/**
 * systemSpeechDevice: the phone's own voice and speech recognition (SystemSpeechModule), faked at the
 * native edge. Like Android and iOS, it keeps a queue, says one text at a time in order, and reports
 * what it did as events. It decides nothing: the test says when the phone has spoken.
 *
 * Install after installNativeBoundary (or launchSpeech), which starts a fresh module graph, with that
 * boundary's native events (`litertEvents`: one emitter carries every native module's).
 */
import type { FakeEmitterHandle } from './nativeBoundary';
import type { SystemSpeechEvent, SystemVoice } from '../../src/services/systemSpeech';

export interface Utterance {
  id: string;
  text: string;
  voiceId: string | null;
  speed: number;
}

export const PHONE_VOICES: SystemVoice[] = [
  { id: 'en-gb-1', language: 'en-GB', languageLabel: 'English (United Kingdom)', isDefault: false },
  { id: 'en-us-1', language: 'en-US', languageLabel: 'English (United States)', isDefault: true },
  { id: 'fr-fr-1', language: 'fr-FR', languageLabel: 'French (France)', isDefault: false },
];

export interface SystemSpeechOptions {
  voices?: SystemVoice[];
  recognizes?: boolean;
}

export function installSystemSpeech(
  events: Pick<FakeEmitterHandle, 'emit'>,
  { voices = PHONE_VOICES, recognizes = true }: SystemSpeechOptions = {},
) {
  const RN = require('react-native');
  const queue: Utterance[] = [];
  let answer: string | { code: string; message: string } = '';
  let thinking: Promise<void> = Promise.resolve();
  const heardFiles: Array<{ path: string; language: string }> = [];
  const emit = (event: Partial<SystemSpeechEvent> & Pick<SystemSpeechEvent, 'type' | 'id'>) =>
    events.emit('SystemSpeechEvent', { value: 0, ...event });

  RN.NativeModules.SystemSpeechModule = {
    voices: async () => voices,
    speak: (id: string, text: string, voiceId: string | null, speed: number) => {
      queue.push({ id, text, voiceId, speed });
    },
    stopSpeaking: () => { queue.length = 0; },
    canRecognize: async () => recognizes,
    transcribe: async (path: string, language: string) => {
      heardFiles.push({ path, language });
      await thinking;
      if (typeof answer === 'string') return answer;
      throw Object.assign(new Error(answer.message), { code: answer.code });
    },
    addListener: () => undefined,
    removeListeners: () => undefined,
  };

  return {
    /** What the phone holds to say, the first being said now. */
    queue,
    heardFiles,
    /** The phone reaches this character of the text it is saying. */
    reach(characters: number) {
      emit({ type: 'start', id: queue[0].id });
      emit({ type: 'range', id: queue[0].id, value: characters });
    },
    /** The phone says the first text to its end. */
    finishOne() {
      const { id } = queue.shift()!;
      emit({ type: 'start', id });
      emit({ type: 'done', id });
    },
    fail() {
      emit({ type: 'error', id: queue[0].id });
    },
    willHear(next: typeof answer) { answer = next; },
    /** The phone takes its time over a recording. The returned call lets it answer. */
    thinksUntilTold() {
      let answerNow: () => void = () => {};
      thinking = new Promise(resolve => { answerNow = resolve; });
      return answerNow;
    },
  };
}
