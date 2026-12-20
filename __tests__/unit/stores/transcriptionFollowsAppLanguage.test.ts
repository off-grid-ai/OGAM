/**
 * Transcription follows the app language until you pick one. A language it only followed must not
 * turn into a pick: switching the app to German and back left speech in German (emulator, 2026-12-20).
 */
import { useLocaleStore } from '../../../src/stores/localeStore';
import { useWhisperStore } from '../../../src/stores/whisperStore';

describe('transcription language and the app language', () => {
  beforeEach(() => {
    useLocaleStore.getState().setPicked('en');
    // A fresh install: English, never picked in voice settings (the flag is unset until something sets it).
    useWhisperStore.setState({ transcriptionLanguage: 'en', transcriptionLanguagePicked: undefined, downloadedModelId: null });
  });

  it('follows the app to German and back to English', () => {
    useLocaleStore.getState().setPicked('de');
    expect(useWhisperStore.getState().transcriptionLanguage).toBe('de');
    useLocaleStore.getState().setPicked('en');
    expect(useWhisperStore.getState().transcriptionLanguage).toBe('en');
  });

  it('keeps a language you picked, whatever the app language does', () => {
    useWhisperStore.getState().setTranscriptionLanguage('fr');
    useLocaleStore.getState().setPicked('de');
    expect(useWhisperStore.getState().transcriptionLanguage).toBe('fr');
    useLocaleStore.getState().setPicked('en');
    expect(useWhisperStore.getState().transcriptionLanguage).toBe('fr');
  });

  it('keeps your saved pick when the app language changes while the settings are loading', async () => {
    // Before loading, "picked" is unknown: a guess written then replaced a saved pick (review on #868).
    const asyncStorage = require('@react-native-async-storage/async-storage');
    const AsyncStorage = asyncStorage.default ?? asyncStorage;
    await AsyncStorage.setItem('local-llm-whisper-storage', JSON.stringify({
      state: { transcriptionLanguage: 'fr', transcriptionLanguagePicked: true }, version: 0,
    }));
    const loading = useWhisperStore.persist.rehydrate();
    const pick = () => {
      const { transcriptionLanguage, transcriptionLanguagePicked } = useWhisperStore.getState();
      return { transcriptionLanguage, transcriptionLanguagePicked };
    };
    const before = pick();
    useLocaleStore.getState().setPicked('de');
    // Nothing changes while loading: the change waits for the saved settings.
    expect(pick()).toEqual(before);
    await loading;
    expect(useWhisperStore.getState()).toMatchObject({ transcriptionLanguage: 'fr', transcriptionLanguagePicked: true });
  });
});
