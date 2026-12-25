import React, { useEffect, useMemo } from 'react';
import { useWhisperStore } from '../stores/whisperStore';
import { SettingsOptionSelect } from './SettingsOptionSelect';
import { callHook, HOOKS } from '../bootstrap/hookRegistry';
import { languagesForTranscriptionModel } from '../services/whisperModels';

interface TranscriptionLanguageSelectProps {
  testID?: string;
}

/** One language setting for every local speech-to-text entry point. */
export const TranscriptionLanguageSelect: React.FC<TranscriptionLanguageSelectProps> = ({
  testID = 'transcription-language-select',
}) => {
  const downloadedModelId = useWhisperStore((state) => state.downloadedModelId);
  const language = useWhisperStore((state) => state.transcriptionLanguage);
  const setLanguage = useWhisperStore((state) => state.setTranscriptionLanguage);
  const syncLanguage = useWhisperStore((state) => state.syncTranscriptionLanguage);
  const languages = useMemo(
    () => languagesForTranscriptionModel(downloadedModelId),
    [downloadedModelId],
  );
  const options = useMemo(
    () => languages.map(({ code, label }) => ({ value: code, label })),
    [languages],
  );
  const supportedValue = options.some((option) => option.value === language)
    ? language
    : options[0]?.value ?? 'en';

  // A model that does not accept the language: fall back without counting it as the person's pick.
  useEffect(() => {
    if (supportedValue !== language) syncLanguage();
  }, [language, syncLanguage, supportedValue]);

  const selectLanguage = (nextLanguage: string) => {
    setLanguage(nextLanguage);
    if (nextLanguage !== 'auto') {
      callHook(HOOKS.audioSelectLanguage, nextLanguage);
    }
  };

  return (
    <SettingsOptionSelect
      testID={testID}
      label="Language"
      value={supportedValue}
      options={options}
      onChange={selectLanguage}
      description={options.length === 1
        ? 'This model supports English.'
        : options.some(option => option.value === 'auto')
        ? 'Choose a language or use auto-detect.'
        : 'Choose the language you speak.'}
    />
  );
};
