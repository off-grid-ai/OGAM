import { EmbeddingModelsTab } from './EmbeddingModelsTab';
import type { HFSearchResult } from '@offgrid/models';
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { TouchableOpacity } from '../../components/Touchable';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRoute, RouteProp } from '@react-navigation/native';
import { MainTabParamList } from '../../navigation/types';
import Icon from 'react-native-vector-icons/Feather';
import { CustomAlert, hideAlert } from '../../components/CustomAlert';
import { RECOMMENDED_MODELS, SPACING } from '../../constants';
import { useTheme, useThemedStyles } from '../../theme';
import { useModelsScreen } from './useModelsScreen';
import { createStyles } from './styles';
import { TextModelsTab } from './TextModelsTab';
import { ImageModelsTab } from './ImageModelsTab';
import { VoiceModelsUpsell } from '../../components/models/VoiceModelsUpsell';
import { VideoUpsell } from '../../components/models/VideoUpsell';
import { TranscriptionModelsTab } from './TranscriptionModelsTab';
import { SpeechSettingsLink } from './SpeechSettingsLink';
import { useSlot, SLOTS } from '../../bootstrap/slotRegistry';
import type { ModelTab } from './types';
import { HEADER_ICON, ScreenHeader } from '../../components/ScreenHeader';
import { checkForNewModels, useModelCatalogStore, withRemoteCatalog, type CatalogCheckResult } from '../../stores/modelCatalogStore';
import { CatalogCheckSheet } from '../../components/models/CatalogCheckSheet';
import { proGateShown } from '../../services/analytics/analytics';
import { UnderlineTabs } from '../../components/UnderlineTabs';
import { useIsFocused } from '@react-navigation/native';
import { LivingField } from '../../components/LivingField';
import { useGetPro } from '../../hooks/useGetPro';

const MODEL_TABS: ReadonlyArray<{
  key: ModelTab;
  label: string;
  testID?: string;
}> = [
  { key: 'text', label: 'Text' },
  { key: 'embedding', label: 'Documents', testID: 'embedding-tab' },
  { key: 'image', label: 'Image' },
  { key: 'video', label: 'Video', testID: 'video-models-tab' },
  { key: 'voice', label: 'Voice', testID: 'voice-models-tab' },
  { key: 'transcription', label: 'Transcription', testID: 'transcription-models-tab' },
];

interface ModelsScreenProps {
  embedded?: boolean;
}

const ScreenFrame: React.FC<{
  embedded: boolean;
  styles: ReturnType<typeof createStyles>;
  children: React.ReactNode;
}> = ({ embedded, styles, children }) => {
  const isFocused = useIsFocused();
  return embedded ? (
    <View style={[styles.container, embeddedStyles.container]} testID="embedded-models-screen">{children}</View>
  ) : (
    <SafeAreaView style={styles.container} edges={['top']} testID="models-screen">
      {/* The living field behind the tab, resting while the tab is hidden. */}
      <LivingField active={isFocused} />
      {children}
    </SafeAreaView>
  );
};

const HideWhenEmbedded: React.FC<{
  embedded: boolean;
  children: React.ReactNode;
}> = ({ embedded, children }) => (
  <View style={embedded ? collapsedStyle.hidden : undefined}>{children}</View>
);

export const ModelsScreen: React.FC<ModelsScreenProps> = ({
  embedded = false,
}) => {
  const { colors } = useTheme();
  const getPro = useGetPro();
  const styles = useThemedStyles(createStyles);
  const vm = useModelsScreen();
  const [selectedVideoModel, setSelectedVideoModel] = useState<HFSearchResult | null>(null);
  // Pro fills this slot with the real voice-models panel (engine + downloads).
  // The Voice tab always renders; when the slot is empty (free / non-pro) we
  // show an upsell so users can see what Pro adds.
  const VoiceModelsPanel = useSlot(SLOTS.modelsScreenVoiceTab);
  // Video is Pro: same pattern as Voice.
  const VideoModelsPanel = useSlot(SLOTS.modelsScreenVideoTab);
  const route = useRoute<RouteProp<MainTabParamList, 'ModelsTab'>>();
  const isCheckingCatalog = useModelCatalogStore(s => s.isChecking);
  // What the last "check for new models" found, shown in a sheet until dismissed.
  const [catalogResult, setCatalogResult] = useState<CatalogCheckResult | null>(null);
  const handleCheckForNewModels = () => { checkForNewModels().then(setCatalogResult).catch(() => setCatalogResult({ status: 'failed' })); };

  // Reset to model list view when tab loses focus (e.g. user switches away)
  // vm.setSelectedModel / vm.setModelFiles are useState setters — stable across renders.
  // Do NOT use [vm] as dependency — vm is a new object every render, which would
  // cause the cleanup to fire on every re-render and immediately undo model selection.
  const didAutoSelect = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const { initialTab, repairModelId, initialSearchQuery } = route.params ?? {};
      if (initialTab) vm.setActiveTab(initialTab);
      // Deep-link from the chat "get an accelerated model" banner: land on the Text
      // tab with the HF search prefilled (the debounced search in useTextModels fires
      // on the query change). Guarded so it seeds once per navigation.
      if (initialSearchQuery && !didAutoSelect.current) {
        vm.setActiveTab('text');
        vm.setSearchQuery(initialSearchQuery);
      }
      if (repairModelId && !didAutoSelect.current) {
        didAutoSelect.current = true;
        const match = withRemoteCatalog('text', RECOMMENDED_MODELS).find(m => m.id === repairModelId);
        if (match) vm.handleSelectModel({ id: match.id, name: match.name, author: match.id.split('/')[0], description: match.description, modelType: match.type, paramCount: match.params, minRamGB: match.minRam, downloads: 0, likes: 0, tags: [], lastModified: '', files: [] });
      }
      return () => {
        didAutoSelect.current = false;
        vm.setSelectedModel(null);
        setSelectedVideoModel(null);
        vm.setModelFiles([]);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [route.params?.initialTab, route.params?.repairModelId]),
  );

  const isShowingDetail = (vm.activeTab === 'text' && vm.selectedModel !== null) ||
    (vm.activeTab === 'video' && selectedVideoModel !== null);

  const content = (
    <>
      {/* Collapse header/import/tabs when showing model detail — detail has its own header.
           Use height:0 + overflow:hidden instead of unmounting so AttachStep components
           stay mounted and measured. */}
      <View style={isShowingDetail ? collapsedStyle.hidden : undefined}>
        {/* Header */}
        <HideWhenEmbedded embedded={embedded}>
          <ScreenHeader
            title="Models"
            variant="tab"
            barBelow
            right={
              <View style={headerStyles.actions}>
                <TouchableOpacity
                  style={styles.downloadManagerButton}
                  hitSlop={SPACING.md}
                  onPress={handleCheckForNewModels}
                  disabled={isCheckingCatalog}
                  accessibilityRole="button"
                  accessibilityLabel="Check for new models"
                  accessibilityState={{ busy: isCheckingCatalog }}
                  testID="check-new-models-button"
                >
                  {isCheckingCatalog
                    ? <ActivityIndicator size="small" color={colors.text} />
                    : <Icon name="refresh-cw" size={HEADER_ICON} color={colors.text} />}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.downloadManagerButton}
                  hitSlop={SPACING.md}
                  onPress={() => vm.navigation.navigate('DownloadManager')}
                  testID="downloads-icon"
                  accessibilityRole="button"
                  accessibilityLabel={vm.downloadBadgeCount > 0 ? `Downloads, ${vm.downloadBadgeCount} not finished` : 'Downloads'}
                >
                  <Icon name="download" size={HEADER_ICON} color={colors.text} />
                  {vm.downloadBadgeCount > 0 && (
                    <View style={styles.downloadBadge}>
                      <Text testID="downloads-badge-count" style={styles.downloadBadgeText}>{vm.downloadBadgeCount}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              </View>
            }
          />
        </HideWhenEmbedded>

        <HideWhenEmbedded embedded={embedded}>
          <View>
            {vm.activeTab === 'text' && vm.isImporting && vm.importProgress && (
              <View style={styles.importProgressCard}>
                <View style={styles.importProgressHeader}>
                  <Icon name="file" size={18} color={colors.primary} />
                  <Text style={styles.importProgressText} numberOfLines={1}>
                    Importing {vm.importProgress.fileName}
                  </Text>
                </View>
                <View style={styles.imageProgressBar}>
                  <View
                    style={[
                      styles.imageProgressFill,
                      {
                        width: `${Math.round(vm.importProgress.fraction * 100)}%`,
                      },
                    ]}
                  />
                </View>
                <Text style={styles.importProgressPercent}>
                  {Math.round(vm.importProgress.fraction * 100)}%
                </Text>
              </View>
            )}
          </View>
        </HideWhenEmbedded>

        {/* Tab Bar (horizontally scrollable — four tabs don't fit on a phone) */}
        <UnderlineTabs tabs={MODEL_TABS} active={vm.activeTab} onChange={vm.setActiveTab} />
      </View>

      {/* Text Models Tab */}
      {vm.activeTab === 'text' && (
        <TextModelsTab
          onboarding={embedded}
          searchQuery={vm.searchQuery}
          setSearchQuery={vm.setSearchQuery}
          isLoading={vm.isLoading}
          isRefreshing={vm.isRefreshing}
          hasSearched={vm.hasSearched}
          searchUnreachable={vm.searchUnreachable}
          selectedModel={vm.selectedModel}
          setSelectedModel={vm.setSelectedModel}
          modelFiles={vm.modelFiles}
          setModelFiles={vm.setModelFiles}
          isLoadingFiles={vm.isLoadingFiles}
          filesUnreachable={vm.filesUnreachable}
          filterState={vm.filterState}
          textFiltersVisible={vm.textFiltersVisible}
          setTextFiltersVisible={vm.setTextFiltersVisible}
          filteredResults={vm.filteredResults}
          recommendedAsModelInfo={vm.recommendedAsModelInfo}
          trendingAsModelInfo={vm.trendingAsModelInfo}
          ramGB={vm.ramGB}
          deviceRecommendation={vm.deviceRecommendation}
          hasActiveFilters={vm.hasActiveFilters}
          downloadedModels={vm.downloadedModels}
          alertState={vm.alertState}
          setAlertState={vm.setAlertState}
          focusTrigger={vm.focusTrigger}
          handleSearch={vm.handleSearch}
          handleRefresh={vm.handleRefresh}
          handleImportLocalModel={vm.handleImportLocalModel}
          isImporting={vm.isImporting}
          handleSelectModel={vm.handleSelectModel}
          handleDownload={vm.handleDownload}
          handleRepairMmProj={vm.handleRepairMmProj}
          handleCancelDownload={vm.handleCancelDownload}
          handleDeleteModel={vm.handleDeleteModel}
          clearFilters={vm.clearFilters}
          toggleFilterDimension={vm.toggleFilterDimension}
          toggleOrg={vm.toggleOrg}
          setEngineFilter={vm.setEngineFilter}
          setTypeFilter={vm.setTypeFilter}
          setSourceFilter={vm.setSourceFilter}
          setSizeFilter={vm.setSizeFilter}
          setQuantFilter={vm.setQuantFilter}
          setSortOption={vm.setSortOption}
          isModelDownloaded={vm.isModelDownloaded}
          getDownloadedModel={vm.getDownloadedModel}
          isRepairingVisionModel={vm.isRepairingVisionModel}
        />
      )}

      {vm.activeTab === 'embedding' && <EmbeddingModelsTab />}

      {/* Image Models Tab */}
      {vm.activeTab === 'video' && (
        VideoModelsPanel
          ? <VideoModelsPanel selected={selectedVideoModel} setSelected={setSelectedVideoModel} />
          : <VideoUpsell
              onGetPro={() => {
                proGateShown('video');
                getPro('models-video');
              }}
            />
      )}
      {vm.activeTab === 'image' && (
        <ImageModelsTab
          imageSearchQuery={vm.imageSearchQuery}
          setImageSearchQuery={vm.setImageSearchQuery}
          hfModelsLoading={vm.hfModelsLoading}
          hfModelsError={vm.hfModelsError}
          filteredHFModels={vm.filteredHFModels}
          availableHFModels={vm.availableHFModels}
          backendFilter={vm.backendFilter}
          setBackendFilter={vm.setBackendFilter}
          styleFilter={vm.styleFilter}
          setStyleFilter={vm.setStyleFilter}
          sdVersionFilter={vm.sdVersionFilter}
          setSdVersionFilter={vm.setSdVersionFilter}
          imageFilterExpanded={vm.imageFilterExpanded}
          setImageFilterExpanded={vm.setImageFilterExpanded}
          imageFiltersVisible={vm.imageFiltersVisible}
          setImageFiltersVisible={vm.setImageFiltersVisible}
          hasActiveImageFilters={vm.hasActiveImageFilters}
          showRecommendedOnly={vm.showRecommendedOnly}
          setShowRecommendedOnly={vm.setShowRecommendedOnly}
          showRecHint={vm.showRecHint}
          setShowRecHint={vm.setShowRecHint}
          imageRec={vm.imageRec}
          ramGB={vm.ramGB}
          imageRecommendation={vm.imageRecommendation}
          handleDownloadImageModel={vm.handleDownloadImageModel}
          handleCancelImageDownload={vm.handleCancelImageDownload}
          loadHFModels={vm.loadHFModels}
          clearImageFilters={vm.clearImageFilters}
          setUserChangedBackendFilter={vm.setUserChangedBackendFilter}
          isRecommendedModel={vm.isRecommendedModel}
        />
      )}

      {/* Voice and transcription settings live in one place, Model settings > Voice; the library links there. */}
      {(vm.activeTab === 'voice' || vm.activeTab === 'transcription') && <SpeechSettingsLink />}

      {/* Voice Models Tab: pro panel when registered, otherwise an upsell. */}
      {vm.activeTab === 'voice' && (
        VoiceModelsPanel
          ? <VoiceModelsPanel showRemoteModels={false} />
          : <VoiceModelsUpsell
              onGetPro={() => {
                proGateShown('voice');
                getPro('models-voice');
              }}
            />
      )}

      {/* Transcription Models Tab (speech-to-text, core). */}
      {vm.activeTab === 'transcription' && (
        <TranscriptionModelsTab
          showRemoteModels={false}
        />
      )}

      <CustomAlert {...vm.alertState} onClose={() => vm.setAlertState(hideAlert())} />
      <CatalogCheckSheet result={catalogResult} onClose={() => setCatalogResult(null)} />
    </>
  );

  return <ScreenFrame embedded={embedded} styles={styles}>{content}</ScreenFrame>;
};

const collapsedStyle = StyleSheet.create({
  hidden: { height: 0, overflow: 'hidden' },
});

const headerStyles = StyleSheet.create({
  // Covers the two 44 pt frames' -8 margins, so they never overlap.
  actions: { flexDirection: 'row', alignItems: 'center', gap: SPACING.lg },
});

const embeddedStyles = StyleSheet.create({
  container: { marginHorizontal: -SPACING.md },
});
