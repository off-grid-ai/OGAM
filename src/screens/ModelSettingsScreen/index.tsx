import { FastestSettingsButton } from '../../components/settings/FastestSettingsButton';
import React, { useState } from 'react';
import { View, Text } from 'react-native';
import { ScrollView } from '../../components/ScrollView';
import { TouchableOpacity } from '../../components/Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useNavigation, NavigationRouteContext, type RouteProp } from '@react-navigation/native';
import type { RootStackParamList } from '../../navigation/types';
import { Button } from '../../components';
import {
  CustomAlert,
  showAlert,
  hideAlert,
  AlertState,
  initialAlertState,
} from '../../components/CustomAlert';
import { useTheme, useThemedStyles } from '../../theme';
import { useAppStore } from '../../stores';
import { createStyles } from './styles';
import { SystemPromptSection } from '../../components/settings/SystemPromptSection';
import { ImageGenerationSection } from './ImageGenerationSection';
import { TextGenerationSection } from './TextGenerationSection';
import { VoiceTurnSettings } from '../../components/settings/voiceSections';
import { GeneralGenerationControls } from '../../components/settings/GeneralGenerationControls';
import { getSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { WhisperPickerSheet } from '../../components/models/WhisperPickerSheet';
import {
  NO_TRANSCRIPTION_MODEL_LABEL,
  NO_VOICE_MODEL_LABEL,
  useTranscriptionModelSetting,
  useVoiceModelSetting,
} from '../../hooks/useTranscriptionModelSetting';
import { VoiceModelsSheet } from '../../components/models/VoiceModelsSheet';
import { UnderlineTabs, type UnderlineTab } from '../../components/UnderlineTabs';
import { TranscriptionLanguageSelect } from '../../components/TranscriptionLanguageSelect';
import { DictationAnywhere } from '../../components/settings/DictationAnywhere';
import { useRemoteServerStore } from '../../stores';
import { AliveScreen } from '../../components/AliveScreen';
import { SectionLabel } from '../../components/SectionLabel';
import { ScreenHeader } from '../../components/ScreenHeader';
import { BoostPromoCard } from '../../components/BoostPromoCard';
import { WideColumns } from '../../components/WideColumns';

/** A model row: what it is, the chosen model and where it runs, and a chevron into the picker. */
const ModelRow: React.FC<{
  label: string;
  value: string;
  onPress: () => void;
  testID: string;
  styles: ReturnType<typeof createStyles>;
  chevronColor: string;
}> = ({ label, value, onPress, testID, styles, chevronColor }) => (
  <TouchableOpacity style={styles.toggleRow} onPress={onPress} activeOpacity={0.7} testID={testID}>
    <View style={styles.toggleInfo}>
      <Text style={styles.toggleLabel}>{label}</Text>
      <Text style={styles.toggleDesc}>{value}</Text>
    </View>
    <Icon name="chevron-right" size={18} color={chevronColor} />
  </TouchableOpacity>
);

type SettingsTab = NonNullable<NonNullable<RootStackParamList['ModelSettings']>['tab']>;

/**
 * Every model setting, in one place (the chat's settings sheet links here rather than copying them).
 * Tabs, not a stack of accordions (screen review): each tab shows its settings open.
 */
export const ModelSettingsScreen: React.FC = () => {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const resetSettings = useAppStore(s => s.resetSettings);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  // The route's tab, read without requiring one (the screen also renders outside a stack).
  const route = React.useContext(NavigationRouteContext) as
    | RouteProp<RootStackParamList, 'ModelSettings'>
    | undefined;
  const [tab, setTab] = useState<SettingsTab>(route?.params?.tab ?? 'general');
  const [whisperOpen, setWhisperOpen] = useState(false);
  const [voiceModelsOpen, setVoiceModelsOpen] = useState(false);
  const textIsRemote = useRemoteServerStore(s => s.activeServerId != null);
  // TTS is a pro feature injected via a slot (same as the in-chat generation settings). Free builds have no
  // slot → the section is not shown at all.
  const TtsSection = getSlot(SLOTS.generationSettingsTts);
  const VideoSettings = getSlot(SLOTS.generationSettingsVideo);
  const stt = useTranscriptionModelSetting();
  const voice = useVoiceModelSetting();
  const tabs: UnderlineTab<SettingsTab>[] = [
    { key: 'general', label: 'General', testID: 'model-settings-tab-general' },
    { key: 'text', label: 'Text', testID: 'model-settings-tab-text' },
    { key: 'image', label: VideoSettings ? 'Image & video' : 'Image', testID: 'model-settings-tab-image' },
    { key: 'voice', label: 'Voice', testID: 'model-settings-tab-voice' },
  ];

  const handleReset = () => {
    setAlertState(
      showAlert(
        'Reset all settings',
        'This will restore all model settings to their defaults. You may need to reload the model for changes to take effect.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Reset',
            style: 'destructive',
            onPress: () => {
              resetSettings();
              setAlertState(hideAlert());
            },
          },
        ],
      ),
    );
  };

  return (
    <AliveScreen style={styles.container}>
      <ScreenHeader
        title="Model settings"
        onBack={() => navigation.goBack()}
        barBelow
        right={
          // In the header, away from the foot of the page where a tab bar sits on other screens.
          <Button
            title="Reset"
            variant="ghost"
            size="small"
            onPress={handleReset}
            testID="reset-settings-button"
            accessibilityLabel="Reset to defaults"
          />
        }
      />
      <UnderlineTabs tabs={tabs} active={tab} onChange={setTab} />
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
      >
        {tab === 'general' && <BoostPromoCard surface="model_settings" />}
        {tab === 'general' && (
          <View style={styles.sectionsGroup}>
            {/* It places every modality (text, image, video, speech, voice, search), so it leads the card.
                A wide window puts the controls beside the default instructions. */}
            <WideColumns
              left={
                <View style={styles.settingSection}>
                  <FastestSettingsButton />
                  <GeneralGenerationControls />
                </View>
              }
              right={<SystemPromptSection />}
              rightStyle={styles.settingSection}
            />
          </View>
        )}

        {tab === 'text' && (
          <>
            {/* The section draws its own card: wrapping it made a card inside a card (hand test 71). */}
            <TextGenerationSection />
            {textIsRemote ? (
              <Text style={styles.footnote} testID="model-settings-remote-note">
                These apply to models on this phone. A remote server uses its own.
              </Text>
            ) : null}
          </>
        )}

        {tab === 'image' && (
          <>
            {/* Labelled like the Video card under it, so the tab reads as two named groups. */}
            {VideoSettings ? <SectionLabel title="Image" /> : null}
            <ImageGenerationSection />
            {VideoSettings && <VideoSettings alwaysOpen />}
          </>
        )}

        {tab === 'voice' && (
          <>
            {/* The one place for speech, both ways (tester: "the settings are split"). Each half opens
                with its model row, which also says where the model runs: the same picker sheets Home
                opens hold this phone's models and every remote server's, so choosing the model chooses
                the processor too. */}
            <SectionLabel title="Transcription" testID="voice-settings-transcription" />
            <View style={styles.sectionsGroup}>
              <View style={styles.settingSection}>
                <Text style={styles.settingDesc}>
                  {stt.isRemote
                    ? 'Your remote server turns your voice into text, for dictation and voice chat.'
                    : 'Turns your voice into text on this phone, for dictation and voice chat.'}
                </Text>
                <ModelRow
                  label="Transcription model"
                  value={stt.modelName ? `${stt.modelName} · ${stt.runsOn}` : NO_TRANSCRIPTION_MODEL_LABEL}
                  onPress={() => setWhisperOpen(true)}
                  testID="stt-open-picker"
                  styles={styles}
                  chevronColor={colors.textMuted}
                />
                {/* The same transcription, in every app (Android): the bubble beside your keyboard, or the dictation keyboard. */}
                <DictationAnywhere styles={styles} setAlert={setAlertState} />
                <TranscriptionLanguageSelect testID="settings-transcription-language" />
                {/* Voice mode ends a turn on silence. Lives with listening. */}
                <VoiceTurnSettings />
              </View>
            </View>
            {/* Text to speech is Pro, through a slot; free builds show none of it. */}
            {TtsSection && (
              <>
                <SectionLabel title="Spoken replies" style={styles.sectionGap} testID="voice-settings-tts" />
                <View style={styles.sectionsGroup}>
                  <View style={styles.settingSection}>
                    <ModelRow
                      label="Voice model"
                      value={voice.modelName ? `${voice.modelName} · ${voice.runsOn}` : NO_VOICE_MODEL_LABEL}
                      onPress={() => setVoiceModelsOpen(true)}
                      testID="tts-open-picker"
                      styles={styles}
                      chevronColor={colors.textMuted}
                    />
                  </View>
                </View>
                <View style={styles.sectionGap}>
                  <TtsSection />
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
      {whisperOpen ? (
        <WhisperPickerSheet visible onClose={() => setWhisperOpen(false)} />
      ) : null}
      {voiceModelsOpen ? (
        <VoiceModelsSheet visible onClose={() => setVoiceModelsOpen(false)} />
      ) : null}
      <CustomAlert
        visible={alertState.visible}
        title={alertState.title}
        message={alertState.message}
        buttons={alertState.buttons}
        onClose={() => setAlertState(hideAlert())}
      />
    </AliveScreen>
  );
};
