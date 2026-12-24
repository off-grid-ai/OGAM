/**
 * The phone's own speech recognition, seen as a transcription model: no files, no memory, and like
 * Qwen3-ASR it turns a finished recording into text.
 */
import { activeLocale } from '@offgrid/i18n';
import { transcriptionLanguages, type SpeechLanguage } from '@offgrid/speech';
import type { MobileWhisperCatalogModel } from '@offgrid/models';
import { checkSystemRecognition, systemSpeech } from './systemSpeech';

export const SYSTEM_RECOGNIZER_ID = 'system-speech';

export const SYSTEM_RECOGNIZER_CARD: MobileWhisperCatalogModel = {
  id: SYSTEM_RECOGNIZER_ID,
  name: 'Phone speech recognition',
  size: 0,
  lang: 'multi',
  url: '',
  description: 'Uses your phone’s own speech recognition. Nothing to download.',
};

export const isSystemRecognizer = (modelId: string | null | undefined): boolean =>
  modelId === SYSTEM_RECOGNIZER_ID;

/** The languages to offer. The phone must be told one: it does not detect the language by itself. */
export const systemRecognizerLanguages = (): SpeechLanguage[] =>
  transcriptionLanguages('whisper', SYSTEM_RECOGNIZER_ID).filter(({ code }) => code !== 'auto');

/** What the person can do about it, for the failures the phone names. */
function noticeFor(code: string | undefined, language: string): string | undefined {
  const name = systemRecognizerLanguages().find(option => option.code === language)?.label ?? language;
  switch (code) {
    case 'language-not-installed':
      return `Your phone is getting ${name} speech recognition. Try again in a few minutes.`;
    case 'language-not-supported':
      return `Your phone can't recognize ${name} by itself. Choose a Whisper model for it.`;
    case 'not-allowed':
      return 'Turn on Speech Recognition for Off Grid AI in Settings, then try again.';
    default:
      return undefined;
  }
}

/** A failure that says what to do next. */
export class RecognitionError extends Error {
  constructor(message: string, readonly notice?: string) {
    super(message);
  }
}

export class SystemRecognizer {
  readonly name = 'Your phone';
  readonly analytics = { model: SYSTEM_RECOGNIZER_ID, engine: 'system', backend: 'cpu' };
  private loaded = false;

  isLoaded(): boolean {
    return this.loaded;
  }

  async load(): Promise<void> {
    if (!(await checkSystemRecognition())) {
      throw new Error('This phone cannot recognize speech by itself. Choose a Whisper model.');
    }
    this.loaded = true;
  }

  async transcribe(wavPath: string, language?: string): Promise<string> {
    const asked = language && language !== 'auto' ? language : activeLocale().code;
    try {
      return await systemSpeech.transcribe(wavPath, asked);
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      throw new RecognitionError(message ?? String(error), noticeFor(code, asked));
    }
  }

  async release(): Promise<void> {
    this.loaded = false;
  }
}
