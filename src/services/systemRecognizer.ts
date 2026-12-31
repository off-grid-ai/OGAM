/** The phone's own speech recognition, seen as a transcription model: no files and no memory. */
import { transcriptionLanguages, type SpeechLanguage } from '@offgrid/speech';
import type { MobileWhisperCatalogModel } from '@offgrid/models';

const SYSTEM_RECOGNIZER_ID = 'system-speech';
/** What a notice calls it. */
export const SYSTEM_RECOGNIZER_NAME = 'Your phone';

export const SYSTEM_RECOGNIZER_CARD: MobileWhisperCatalogModel = {
  id: SYSTEM_RECOGNIZER_ID,
  name: 'Phone speech recognition',
  size: 0,
  lang: 'multi',
  url: '',
  description: 'Uses the languages your phone has.',
};

export const isSystemRecognizer = (modelId: string | null | undefined): boolean =>
  modelId === SYSTEM_RECOGNIZER_ID;

/** The languages to offer. The phone must be told one: it does not detect the language by itself. */
export const systemRecognizerLanguages = (): SpeechLanguage[] =>
  transcriptionLanguages('whisper', SYSTEM_RECOGNIZER_ID).filter(({ code }) => code !== 'auto');

/** What the person can do about it, for the failures OGAI-E names. */
export function recognitionNotice(code: string | undefined, language: string): string | undefined {
  const name = systemRecognizerLanguages().find(option => option.code === language)?.label ?? language;
  switch (code) {
    case 'language_not_installed':
      return `Your phone needs to download ${name} speech recognition. Say yes if it asks, then try again.`;
    case 'language_not_supported':
      return `Your phone can't recognize ${name} by itself. Choose a Whisper model for it.`;
    case 'not_allowed':
      return 'Turn on Speech Recognition for Off Grid AI in Settings, then try again.';
    default:
      return undefined;
  }
}
