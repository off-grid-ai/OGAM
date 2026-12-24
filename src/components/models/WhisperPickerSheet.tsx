import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import { ScrollView } from '../ScrollView';
import { LoadingDots } from '../LoadingDots';
import Icon from 'react-native-vector-icons/Feather';
import { AppSheet } from '../../components/AppSheet';
import { CustomAlert, showAlert, hideAlert, initialAlertState, type AlertState } from '../CustomAlert';
import { AnimatedPressable } from '../../components/AnimatedPressable';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS, TRACKING } from '../../constants';
import { WHISPER_MODELS } from '../../services/whisperService';
import { whisperDisplayName } from '../../services/whisperModels';
import { useWithRemoteCatalog } from '../../stores/modelCatalogStore';
import { useWhisperStore } from '../../stores/whisperStore';
import { useSttDownloadState } from '../../hooks/useSttDownloadState';
import { RemoteModelOptionsSection } from './RemoteModelOptionsSection';
import { remoteServerManager } from '../../services/remoteServerManager';
import { ModelCard } from '../ModelCard';
import { GROUPED_CARD_ROW, ListGroup } from '../ListGroup';
import { hardwareService } from '../../services/hardware';
import { isSystemRecognizer, SYSTEM_RECOGNIZER_CARD } from '../../services/systemRecognizer';
import { checkSystemRecognition, useSystemRecognition } from '../../services/systemSpeech';
import { isQwenAsrModelId, isQwenAsrOffered, qwenAsrCardFor, QWEN_ASR_MODEL_ID } from '../../services/qwenAsrModel';

type Props = {
  visible: boolean;
  onClose: () => void;
  onClosed?: () => void;
  onBackToModels?: () => void;
};

const languagesFact = (model: { id: string; lang: 'en' | 'multi' }): string => {
  if (isSystemRecognizer(model.id)) return "Your phone's languages";
  if (isQwenAsrModelId(model.id)) return '30 languages';
  return model.lang === 'multi' ? '99 languages' : 'English';
};

/**
 * Transcription (Whisper) model picker. Whisper keeps a single active STT model,
 * so selecting a model downloads it (auto-loading) and replaces the previous one.
 */
export const WhisperPickerSheet: React.FC<Props> = ({
  visible,
  onClose,
  onClosed,
  onBackToModels,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);
  const downloadedModelId = useWhisperStore(s => s.downloadedModelId);
  const isModelLoading = useWhisperStore(s => s.isModelLoading);
  const presentModelIds = useWhisperStore(s => s.presentModelIds);
  const whisperModels = useWithRemoteCatalog('transcription', WHISPER_MODELS);
  // Qwen3-ASR joins the list where this platform runs it and the phone memory guard admits it.
  const asrModel = visible && isQwenAsrOffered(hardwareService.getTotalMemoryGB())
    ? qwenAsrCardFor(QWEN_ASR_MODEL_ID)
    : undefined;
  // The phone's own recognizer first, where the phone has one: it needs no download.
  const hasSystemRecognizer = useSystemRecognition(s => s.available);
  const models = [
    ...(hasSystemRecognizer ? [SYSTEM_RECOGNIZER_CARD] : []),
    ...whisperModels,
    ...(asrModel ? [asrModel] : []),
  ];
  const downloadModel = useWhisperStore(s => s.downloadModel);
  const selectModel = useWhisperStore(s => s.selectModel);
  const deleteModelById = useWhisperStore(s => s.deleteModelById);
  const refreshPresentModels = useWhisperStore(s => s.refreshPresentModels);

  // In-flight download state from the SINGLE owner the Transcription tab also reads, so the picker
  // and the tab can never disagree (the picker used to read only whisperStore.downloadProgressById
  // and missed downloads tracked in the canonical store — device 2026-07-15).
  const { stateFor, anyDownloading } = useSttDownloadState();

  useEffect(() => {
    if (visible) checkSystemRecognition();
  }, [visible]);

  useEffect(() => {
    if (visible && !anyDownloading) refreshPresentModels();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, anyDownloading]);

  return (
    <>
    <AppSheet
      sheet="whisper-picker"
      visible={visible}
      onClose={onClose}
      onClosed={onClosed}
      onBackPress={onBackToModels}
      title="TRANSCRIPTION MODEL"
      // The same sizing as the text, image and video picker. Sized to its content, a long remote list
      // pushed the on-device models below a scroll view that could not reach them.
      snapPoints={['40%', '75%']}
    >
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
      >
        {/* This phone's models first, then other devices', the same order as the text and image pickers
            (hand test 86: the Talk card opened on a list of Mac servers). */}
        <Text style={styles.sectionLabel}>On this phone</Text>
        {/* One glass group with hairlines between rows, as in the text picker (hand test 87). */}
        <ListGroup>
        {models.map(m => {
          const active = downloadedModelId === m.id;
          const builtIn = isSystemRecognizer(m.id);
          const present = builtIn || presentModelIds.includes(m.id);
          // Per-model in-flight state from the shared owner: this row's own progress, disabled only
          // while it is busy — several models can download at once, each with its own percentage.
          const dl = stateFor(m.id);
          const busy = dl?.active ?? false;
          return (
            <ModelCard
              key={m.id}
              compact
              style={GROUPED_CARD_ROW}
              model={{ id: m.id, name: whisperDisplayName(m), author: 'On device', description: m.description }}
              file={{ name: m.name, size: m.size * 1024 * 1024, quantization: '', downloadUrl: '' }}
              facts={[languagesFact(m), 'Transcription']}
              isActive={active}
              isDownloaded={present}
              isDownloading={!!dl?.downloading}
              isQueued={!!dl?.queued}
              downloadProgress={dl?.progress}
              downloadBytes={dl ? { downloaded: dl.currentBytes ?? 0, total: dl.totalBytes ?? 0, bytesPerSecond: dl.bytesPerSecond } : undefined}
              disabled={busy}
              onPress={() => {
                remoteServerManager.clearActiveRemoteMediaModel(
                  'transcription',
                );
                if (present) {
                  if (!active) selectModel(m.id);
                } else downloadModel(m.id);
              }}
              trailing={(() => {
                if (dl?.queued)
                  return (
                    <Icon
                      name="clock"
                      size={16}
                      color={colors.textMuted}
                      testID="whisper-row-queued"
                    />
                  );
                if (dl?.downloading)
                  return (
                    <View testID="whisper-row-progress" />
                  );
                // selectModel sets downloadedModelId optimistically, so the active row IS the one loading —
                // show a spinner on it while it loads (not a premature checkmark), matching text/image.
                if (active && isModelLoading)
                  return (
                    <LoadingDots
                      color={colors.primary}
                      testID="model-row-loading"
                    />
                  );
                if (active)
                  return <Icon name="check" size={16} color={colors.primary} />;
                if (builtIn) return undefined;
                if (present) {
                  return (
                    <AnimatedPressable
                      hapticType="selection"
                      hitSlop={8}
                      accessibilityLabel={`Delete ${m.name} transcription model`}
                      onPress={(event) => {
                        event?.stopPropagation?.();
                        setAlertState(showAlert(
                          'Remove Transcription Model',
                          `Delete "${m.name}"? This will free up about ${m.size} MB.`,
                          [
                            { text: 'Cancel', style: 'cancel' },
                            { text: 'Remove', style: 'destructive', onPress: () => {
                              setAlertState(hideAlert());
                              deleteModelById(m.id);
                            } },
                          ],
                        ));
                      }}
                    >
                      <Icon name="trash-2" size={16} color={colors.textMuted} />
                    </AnimatedPressable>
                  );
                }
                return (
                  <Icon name="download" size={16} color={colors.textMuted} />
                );
              })()}
            />
          );
        })}
        </ListGroup>
        <RemoteModelOptionsSection
          category="transcription"
          onSelect={onClose}
        />
      </ScrollView>
    </AppSheet>
    <CustomAlert
      visible={alertState.visible}
      title={alertState.title}
      message={alertState.message}
      buttons={alertState.buttons}
      onClose={() => setAlertState(hideAlert())}
    />
    </>
  );
};

const createStyles = (colors: ThemeColors) => ({
  scrollView: {
    flexShrink: 1,
  },
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.xl,
    // No gap: each card brings its own bottom margin, the same spacing as the text and image pickers.
  },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    padding: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  rowActive: { borderColor: colors.primary },
  rowInfo: { flex: 1, gap: 2 as number },
  name: { ...TYPOGRAPHY.body, color: colors.text },
  desc: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  meta: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted },
  sectionLabel: {
    ...TYPOGRAPHY.label,
    color: colors.textMuted,
    textTransform: 'uppercase' as const,
    letterSpacing: TRACKING.label,
    marginBottom: SPACING.sm,
  },
});
