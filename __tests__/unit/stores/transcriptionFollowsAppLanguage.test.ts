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

  it('changes nothing before the saved settings have loaded', () => {
    // Before loading, "picked" is unknown: a guess written then replaced a saved pick (review on #868).
    const loaded = jest.spyOn(useWhisperStore.persist, 'hasHydrated').mockReturnValue(false);
    useLocaleStore.getState().setPicked('de');
    expect(useWhisperStore.getState()).toMatchObject({ transcriptionLanguage: 'en', transcriptionLanguagePicked: undefined });
    loaded.mockRestore();
  });
});
