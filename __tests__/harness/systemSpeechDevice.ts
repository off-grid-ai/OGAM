/**
 * systemSpeechDevice: the phone's own voice and speech recognition (OGAI-E's native module, OgaiSpeech), faked at the
 * native edge. Like Android and iOS, it makes one text at a time into sound and turns a recording into text. It decides
 * nothing: the sound plays on speechDevice's output, when the test plays time.
 *
 * Install after installNativeBoundary (or launchSpeech), which starts a fresh module graph.
 */
import type { Voice } from '@ogai/react-native';

export interface Utterance {
  text: string;
  voiceId: string | null;
  speed: number;
}

export const PHONE_VOICES: Voice[] = [
  { id: 'en-gb-1', language: 'en-GB', languageLabel: 'English (United Kingdom)', isDefault: false },
  { id: 'en-us-1', language: 'en-US', languageLabel: 'English (United States)', isDefault: true },
  { id: 'fr-fr-1', language: 'fr-FR', languageLabel: 'French (France)', isDefault: false },
];

export interface SystemSpeechOptions {
  voices?: Voice[];
  recognizes?: boolean;
}

const SAMPLE_RATE = 24000;
/** One second of quiet, as the phone hands sound over: 16-bit samples in base64. */
const oneSecond = () => Buffer.alloc(SAMPLE_RATE * 2).toString('base64');

export function installSystemSpeech({ voices = PHONE_VOICES, recognizes = true }: SystemSpeechOptions = {}) {
  const said: Utterance[] = [];
  let failing = false;
  let answer: string | { code: string; message: string } = '';
  let thinking: Promise<void> = Promise.resolve();
  const heardFiles: Array<{ path: string; language: string }> = [];

  require('react-native').NativeModules.OgaiSpeech = {
    voices: async () => voices,
    synthesize: async (text: string, voiceId: string | null, speed: number) => {
      if (failing) throw new Error('The speech service went away');
      said.push({ text, voiceId, speed });
      return { audio: oneSecond(), sampleRate: SAMPLE_RATE };
    },
    stop: () => undefined,
    canRecognize: async () => recognizes,
    transcribe: async (path: string, language: string) => {
      heardFiles.push({ path, language });
      await thinking;
      if (typeof answer === 'string') return answer;
      throw Object.assign(new Error(answer.message), { code: answer.code });
    },
  };

  return {
    /** Every text the phone turned into sound, in order. */
    said,
    heardFiles,
    /** From now on the phone's voice fails. */
    fail() { failing = true; },
    willHear(next: typeof answer) { answer = next; },
    /** The phone takes its time over a recording. The returned call lets it answer. */
    thinksUntilTold() {
      let answerNow: () => void = () => {};
      thinking = new Promise(resolve => { answerNow = resolve; });
      return answerNow;
    },
  };
}
