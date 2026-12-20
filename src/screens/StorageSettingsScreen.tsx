import { statFile } from '../utils/fileStat';
import { videoModelDirectory } from '../services/videoModelFiles';
import { videoModelDisplayName } from '../utils/modelHelpers';
import {
  deleteVideoPack,
  documentIndexBytes,
  generatedVideoBytes,
  searchModelBytes,
} from '../services/storageBreakdown';
import React, { useEffect, useState, useCallback } from 'react';
import { View, Text } from 'react-native';
import { ScrollView } from '../components/ScrollView';
import { isClassifierModel } from '../services/classifierModel';
import { TouchableOpacity } from '../components/Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Card } from '../components';
import { CustomAlert, showAlert, hideAlert, AlertState, initialAlertState } from '../components/CustomAlert';
import { useTheme, useThemedStyles } from '../theme';
import { SPACING } from '../constants';
import { useAppStore, useChatStore } from '../stores';
import { useDownloadStore } from '../stores/downloadStore';
import { hardwareService, modelManager, whisperService } from '../services';
import { OrphanedFilesSection } from './OrphanedFilesSection';
import { createStyles } from './StorageSettingsScreen.styles';
import { useWhisperStore } from '../stores/whisperStore';
import { useModelDownloads } from '../services/modelDownloadService/useModelDownloads';
import type { RootStackParamList } from '../navigation/types';
import { AliveScreen } from '../components/AliveScreen';
import { WideColumns } from '../components/WideColumns';
import { ScreenHeader } from '../components/ScreenHeader';
import { SectionLabel } from '../components/SectionLabel';

/** A number with what it counts ("15 models", "1 chat"): bare counts beside sizes read as one unit (hand test 84). */
const count = (n: number, noun: string): string => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;

export const StorageSettingsScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [storageUsed, setStorageUsed] = useState(0);
  const [availableStorage, setAvailableStorage] = useState(0);
  const [extra, setExtra] = useState({ videos: 0, search: 0, index: 0 });
  // Until the first measurement lands, sizes read "Measuring…", never a false "0 B".
  const [measured, setMeasured] = useState(false);
  const size = (bytes: number) => (measured ? hardwareService.formatBytes(bytes) : 'Measuring…');
  const generatedVideoCount = useAppStore(s => s.generatedVideos.length);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  const { downloadedModels, downloadedImageModels, downloadedVideoModels, settings } =
    useAppStore();
  // The intent classifier is a utility model, not one of your chat models.
  const chatModelCount = downloadedModels.filter(m => !isClassifierModel(m.id, settings.classifierModelId)).length;
  const { conversations } = useChatStore();
  const transcriptionModelCount = useWhisperStore(s => s.presentModelIds.length);
  const speechModels = useModelDownloads().filter(
    model => model.modelType === 'tts' && model.status === 'completed',
  );
  const speechModelCount = speechModels.length;
  // Voices and transcription models live outside the model stores; the total counts them too, as Downloads does.
  const speechBytes = speechModels.reduce((total, model) => total + (model.sizeBytes ?? 0), 0);
  const downloads = useDownloadStore(s => s.downloads);
  const removeFromStore = useDownloadStore(s => s.remove);

  const imageStorageUsed = downloadedImageModels.reduce(
    (total, m) => total + (m.size || 0),
    0,
  );

  // A "stale" entry is a store entry missing the basic fields needed to
  // display or finalize it. Now sourced from the unified download store.
  const staleDownloads = Object.values(downloads).filter(entry => {
    return !entry.modelId || !entry.fileName || !entry.combinedTotalBytes;
  });

  const loadStorageInfo = useCallback(async () => {
    const videoSizes = await Promise.all(downloadedVideoModels.flatMap(model =>
      model.files.map(async file => {
        const facts = await statFile(`${videoModelDirectory(model.id)}/${file.name}`);
        return facts?.isFile ? facts.size : 0;
      }),
    ));
    const videoStorageUsed = videoSizes.reduce((total, bytes) => total + bytes, 0);
    const used = await modelManager.getStorageUsed();
    const available = await modelManager.getAvailableStorage();
    const [videos, search, index, transcription] = await Promise.all([
      generatedVideoBytes(), searchModelBytes(), documentIndexBytes(),
      whisperService.listDownloadedModels().then(ms => ms.reduce((total, m) => total + m.sizeBytes, 0)).catch(() => 0),
    ]);
    setExtra({ videos, search, index });
    setStorageUsed(used + imageStorageUsed + videoStorageUsed + search + transcription + speechBytes);
    setAvailableStorage(available);
    setMeasured(true);
  }, [imageStorageUsed, downloadedVideoModels, speechBytes, transcriptionModelCount]);

  const confirmDeleteVideoPack = (id: string, name: string) => {
    setAlertState(
      showAlert('Delete video model?', `Delete "${name}" from this phone?`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            setAlertState(hideAlert());
            deleteVideoPack(id).then(loadStorageInfo).catch(() => undefined);
          },
        },
      ]),
    );
  };

  useEffect(() => {
    loadStorageInfo();
    // A new or deleted video changes the Videos and Films row.
  }, [loadStorageInfo, generatedVideoCount]);

  const handleClearStaleDownload = useCallback(
    (modelKey: string) => {
      removeFromStore(modelKey);
    },
    [removeFromStore],
  );

  const handleClearAllStaleDownloads = useCallback(() => {
    setAlertState(
      showAlert(
        'Clear unfinished downloads',
        `Clear ${staleDownloads.length} ${staleDownloads.length === 1 ? 'download' : 'downloads'}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Clear all',
            style: 'destructive',
            onPress: () => {
              setAlertState(hideAlert());
              for (const entry of staleDownloads) {
                removeFromStore(entry.modelKey);
              }
            },
          },
        ],
      ),
    );
  }, [staleDownloads, removeFromStore]);

  const totalStorage = storageUsed + availableStorage;
  const usedPercentage = totalStorage > 0 ? (storageUsed / totalStorage) * 100 : 0;

  return (
    <AliveScreen style={styles.container}>
      <ScreenHeader title="Storage" onBack={() => navigation.goBack()} />

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
      >
        {/* Wide window: the space and what uses it on the left, what to do about it on the right. */}
        <WideColumns
          left={
            <>
            <SectionLabel title="Space on this phone" />
            <Card style={styles.section}>
              <View style={styles.storageBar}>
                <View style={[styles.storageUsed, { width: `${Math.min(usedPercentage, 100)}%` }]} />
              </View>
              <View style={styles.storageLegend}>
                <View style={styles.legendItem}>
                  <View
                    style={[styles.legendDot, { backgroundColor: colors.textSecondary }]}
                  />
                  <Text style={styles.legendText}>
                    Used: {size(storageUsed)}
                  </Text>
                </View>
                <View style={styles.legendItem}>
                  <View
                    style={[
                      styles.legendDot,
                      { backgroundColor: colors.surfaceLight },
                    ]}
                  />
                  <Text style={styles.legendText}>
                    Free: {size(availableStorage)}
                  </Text>
                </View>
              </View>
            </Card>

            <SectionLabel title="What uses it" />
            <Card style={styles.section}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Chat models</Text>
                <Text style={styles.infoValue}>{count(chatModelCount, 'model')}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Image models</Text>
                <Text style={styles.infoValue}>{count(downloadedImageModels.length, 'model')}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Video models</Text>
                <Text style={styles.infoValue}>{count(downloadedVideoModels.length, 'model')}</Text>
              </View>
              {downloadedVideoModels.map(model => (
                <View key={model.id} style={styles.infoRow}>
                  <Text style={[styles.infoLabel, styles.indented]} numberOfLines={1}>
                    {videoModelDisplayName(model.id, model.name)}
                  </Text>
                  <TouchableOpacity
                    onPress={() => confirmDeleteVideoPack(model.id, videoModelDisplayName(model.id, model.name))}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${videoModelDisplayName(model.id, model.name)}`}
                    testID={`storage-delete-video-${model.id}`}
                    hitSlop={14}
                  >
                    <Icon name="trash-2" size={16} color={colors.textMuted} />
                  </TouchableOpacity>
                </View>
              ))}
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Document search model</Text>
                <Text style={styles.infoValue}>{size(extra.search)}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Transcription models</Text>
                <Text style={styles.infoValue}>{count(transcriptionModelCount, 'model')}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Voices</Text>
                <Text style={styles.infoValue}>{count(speechModelCount, 'voice')}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>All models</Text>
                <Text style={styles.infoValue}>{size(storageUsed)}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Videos and films</Text>
                <Text style={styles.infoValue}>
                  {count(generatedVideoCount, 'video')} · {size(extra.videos)}
                </Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Document search index</Text>
                <Text style={styles.infoValue}>{size(extra.index)}</Text>
              </View>
              <View style={[styles.infoRow, styles.lastRow]}>
                <Text style={styles.infoLabel}>Conversations</Text>
                <Text style={styles.infoValue}>{count(conversations.length, 'chat')}</Text>
              </View>
            </Card>
            </>
          }
          right={
            <>
            {/* A row in a card, as every way on from Settings: a lone small button between two cards
                hung there (Mac, 2026-11-08: nothing hangs alone). */}
            <Card style={styles.section}>
              <TouchableOpacity
                style={[styles.infoRow, styles.lastRow]}
                onPress={() => navigation.navigate('AutoSetup')}
                accessibilityRole="button"
                accessibilityLabel="Choose models for this phone. Picks what fits its memory"
                testID="storage-auto-setup"
              >
                <View style={styles.infoRowLeft}>
                  <Icon name="cpu" size={16} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Choose models for this phone</Text>
                </View>
                <Icon name="chevron-right" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            </Card>

            {staleDownloads.length > 0 && (
              <>
              {/* The label above its card with its one action beside it, as the other groups (hand test 67). */}
              <View style={styles.labelRow}>
                <SectionLabel title="Unfinished downloads" style={styles.labelInRow} />
                <TouchableOpacity
                  style={styles.clearAllButton}
                  onPress={handleClearAllStaleDownloads}
                  accessibilityRole="button"
                >
                  <Text style={styles.clearAllText}>Clear all</Text>
                </TouchableOpacity>
              </View>
              <Card style={styles.section}>
                <Text
                  style={[
                    styles.hint,
                    { textAlign: 'left' as const, marginBottom: SPACING.md },
                  ]}
                >
                  These stopped before they finished. Clearing them is safe.
                </Text>
                {staleDownloads.map(entry => (
                  <View key={entry.modelKey} style={styles.orphanedRow}>
                    <View style={styles.orphanedInfo}>
                      <Text style={styles.orphanedName} numberOfLines={1}>{entry.fileName || 'Unnamed file'}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.deleteButton}
                      onPress={() => handleClearStaleDownload(entry.modelKey)}
                    >
                      <Icon name="x" size={18} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))}
              </Card>
              </>
            )}

            <OrphanedFilesSection onStorageChange={loadStorageInfo} />

            <Text style={styles.hint}>
              To get more space back, delete models you no longer use in Models.
            </Text>
            </>
          }
        />
      </ScrollView>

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
