import React, { useEffect, useMemo, useState } from 'react';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../navigation/types';
import { View, Text, FlatList, RefreshControl, Platform, type StyleProp, type ViewStyle } from 'react-native';
import { GROUPED_CARD_ROW, ListGroupSeparator, listGroupRowEnds } from '../../components/ListGroup';
import { ListSearchBar } from '../../components/ListSearchBar';
import { TouchableOpacity } from '../../components/Touchable';
import { LIST_CLIPPING_PROPS } from '../../constants/listClipping';
import { LoadingDots } from '../../components/LoadingDots';
import DeviceInfo from 'react-native-device-info';
import Icon from 'react-native-vector-icons/Feather';
import MaterialIcon from 'react-native-vector-icons/MaterialIcons';
import { ScreenHeader } from '../../components/ScreenHeader';
import { bitsLabel, CATALOG, chatEngineOfFile, engineGroups, engineStickers, findModelStory, fitLabel, HELPER_WORDS, modelStanding, modelStory, openingEngine, readableModelName, timedFastest, type ChatEngine, type ModelStory } from '@offgrid/models';
import { fileExceedsBudget, modelFitTier, textModelBudget } from '../../services/memoryBudget';
import { Button, Card, ModelCard } from '../../components';
import { AnimatedEntry } from '../../components/AnimatedEntry';
import { hideAlert, showAlert, AlertState } from '../../components/CustomAlert';
import { useTheme, useThemedStyles } from '../../theme';
import { needsVisionRepair as checkNeedsVisionRepair } from '../../utils/visionRepair';
import { CREDIBILITY_LABELS } from '../../constants';
import { ModelInfo, ModelFile } from '../../types';
import { createStyles } from './styles';
import { useWideLayout } from '../../hooks/useWideLayout';
import { ModelsScreenViewModel } from './useModelsScreen';
import { searchNames } from './useTextModels';
import { useDownloadStore, isActiveStatus, isQueuedStatus } from '../../stores/downloadStore';
import { useAppStore } from '../../stores/appStore';
import { jobBytesDownloaded } from '../../utils/downloadStatus';
import { getUserFacingDownloadMessage } from '../../utils/downloadErrors';
import { makeModelKey } from '../../utils/modelKey';
import { modelSupportsNpuGpu, isAccelerableQuant } from '../../utils/acceleration';
import { aggregateActiveDownloads } from '../../utils/downloadAggregate';
import { TextFiltersSection } from './TextFiltersSection';
import { FilterState, SortOption } from './types';
import { SORT_OPTIONS } from './constants';
import { catalogDownloadBytes, formatNumber, getTextModelCompatibility, modelFactChips, modelSpeedBadges } from './utils';
import { buildCuratedLiteRTFiles, curatedLiteRTDownloadWarning, getCuratedLiteRTEntry, LITERT_PARENT_ID, liteRTRecommendedModel, useCuratedLiteRTEntries } from '../../services/curatedLiteRTRegistry';
import { useWithRemoteCatalog } from '../../stores/modelCatalogStore';
import { useModelVersions } from '../../services/modelVersions';
import { liteRTFileMeta, LITERT_PARENT_RECOMMENDED } from './litertRecommended';
import { modelManager } from '../../services';
import { isLiteRTAvailable } from '../../services/engines';
import { liteRtFileRunsHere, liteRtNpuDriverSentence, liteRtNpuSocOf } from '@offgrid/models';
import { useLiteRtPhone } from '../../hooks/useLiteRtPhone';
import { modelDownloadService } from '../../services/modelDownloadService';
import { uniformDownloadId } from '../../services/modelDownloadService/uniformId';
import { fetchModelFiles, preferredDownloadQuants } from '../../services/modelCatalogFiles';
import { predictGgufCapabilities } from '../../utils/ggufCapabilities';
import { DevicePicksRow } from '../../components/models/DevicePicksRow';
import { BoostPromoCard } from '../../components/BoostPromoCard';
import { devicePicks, phoneFit } from '../../services/devicePicks';
import { hardwareService } from '../../services/hardware';
import { EngineSwitch } from '../../components/EngineSwitch';
import { EngineTag } from '../../components/EngineTag';
import { ModelQuickFilters, type QuickFilter } from '../../components/models/ModelQuickFilters';
import { ModelStoryCard } from '../../components/models/ModelStoryCard';

function hasNonSortFilters(fs: FilterState): boolean {
  return fs.engine !== 'all' || fs.orgs.length > 0 || fs.type !== 'all' || fs.source !== 'all' || fs.size !== 'all' || fs.quant !== 'all';
}

function getEmptyText(hasSearched: boolean, hasActiveFilters: boolean, searchUnreachable = false): string {
  if (!hasSearched) return 'No recommended models available.';
  if (searchUnreachable) return "Couldn't reach Hugging Face to search. Check your connection and try again.";
  if (hasActiveFilters) return 'No models match your filters. Try adjusting or clearing them.';
  return 'No models found. Try a different search term.';
}

type Props = Pick<ModelsScreenViewModel,
  | 'searchQuery' | 'setSearchQuery'
  | 'isLoading' | 'isRefreshing'
  | 'hasSearched' | 'searchUnreachable'
  | 'selectedModel' | 'setSelectedModel'
  | 'modelFiles' | 'setModelFiles'
  | 'isLoadingFiles' | 'filesUnreachable'
  | 'filterState'
  | 'textFiltersVisible' | 'setTextFiltersVisible'
  | 'filteredResults' | 'recommendedAsModelInfo' | 'trendingAsModelInfo'
  | 'ramGB' | 'deviceRecommendation'
  | 'hasActiveFilters'
  | 'downloadedModels'
  | 'alertState' | 'setAlertState'
  | 'focusTrigger'
  | 'handleSearch' | 'handleRefresh'
  | 'handleImportLocalModel' | 'isImporting'
  | 'handleSelectModel' | 'handleDownload' | 'handleRepairMmProj' | 'handleCancelDownload' | 'handleDeleteModel'
  | 'clearFilters'
  | 'toggleFilterDimension' | 'toggleOrg'
  | 'setEngineFilter' | 'setTypeFilter' | 'setSourceFilter' | 'setSizeFilter' | 'setQuantFilter' | 'setSortOption'
  | 'isModelDownloaded' | 'getDownloadedModel' | 'isRepairingVisionModel'
> & { onboarding?: boolean };

type DetailProps = Pick<Props,
  | 'modelFiles' | 'isLoadingFiles' | 'filesUnreachable' | 'filterState' | 'ramGB'
  | 'setAlertState' | 'handleSelectModel'
  | 'getDownloadedModel' | 'isModelDownloaded' | 'isRepairingVisionModel'
  | 'handleDownload' | 'handleRepairMmProj' | 'handleCancelDownload' | 'handleDeleteModel'
> & { selectedModel: ModelInfo; onBack: () => void; onOpenModel: (model: ModelInfo) => void };

// Build the file card's onDownload handler. Whether to show the curated confirm-download
// warning is the registry's single DEVICE-AWARE decision (curatedLiteRTDownloadWarning),
// shared with the onboarding screen — never a static per-model flag re-derived here.
function buildFileDownloadHandler({ s, fileName, sizeBytes, ramGB, proceedDownload, setAlertState }: {
  s: { downloaded: boolean; progress: unknown; hasFailed: boolean };
  fileName: string;
  sizeBytes: number; ramGB: number;
  proceedDownload: () => void;
  setAlertState: (state: AlertState) => void;
}): (() => void) | undefined {
  if (s.downloaded || s.progress || s.hasFailed) return undefined;
  return () => {
    const warning = curatedLiteRTDownloadWarning(fileName, sizeBytes, ramGB);
    if (warning) {
      setAlertState(showAlert(warning.title, warning.message, [
        { text: 'Cancel', style: 'cancel', onPress: () => setAlertState(hideAlert()) },
        { text: 'Download anyway', style: 'default', onPress: () => { setAlertState(hideAlert()); proceedDownload(); } },
      ]));
      return;
    }
    proceedDownload();
  };
}

/** What we can say about the open model. The names answer at once; Hugging Face may trace a changed one to its original. */
function useModelStory({ id, madeFrom }: Pick<ModelInfo, 'id' | 'madeFrom'>): ModelStory {
  const [traced, setTraced] = useState<{ id: string; story: ModelStory }>();
  const known = useMemo(() => modelStory(id, madeFrom), [id, madeFrom]);
  useEffect(() => {
    if (known.kind !== 'unknown' || id.startsWith('offgrid/')) return undefined;
    let left = false;
    findModelStory(id, madeFrom).then(story => { if (!left) setTraced({ id, story }); }).catch(() => undefined);
    return () => { left = true; };
  }, [id, madeFrom, known]);
  return traced?.id === id ? traced.story : known;
}

const ModelDetailView: React.FC<DetailProps> = ({
  selectedModel, modelFiles, isLoadingFiles, filesUnreachable, filterState, ramGB,
  setAlertState, handleSelectModel, onOpenModel, onBack,
  getDownloadedModel, isModelDownloaded, isRepairingVisionModel,
  handleDownload, handleRepairMmProj, handleCancelDownload, handleDeleteModel,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [showAllSizes, setShowAllSizes] = useState(false);
  const [pickedEngine, setPickedEngine] = useState<ChatEngine | undefined>(
    // A list filtered by engine opens its models on that engine.
    filterState.engine === 'all' ? undefined : filterState.engine,
  );
  const name = readableModelName(selectedModel.name, selectedModel.id);
  const liteRTEntries = useCuratedLiteRTEntries();
  const liteRTMetaByFile = useMemo(() => liteRTFileMeta(liteRTEntries), [liteRTEntries]);
  const liteRtPhone = useLiteRtPhone();
  const catalog = useWithRemoteCatalog('models', CATALOG);
  // The same model for the phone's other chat engines, on the model's own page: that is where a person who picked the
  // model looks for them. Each belongs to the repo that holds it, so one copy is one download everywhere.
  const { versions, looking } = useModelVersions(selectedModel, ramGB, liteRtPhone);
  const versionOf = (file: ModelFile) => versions.find(version => version.file.name === file.name);
  const modelOf = (file: ModelFile): ModelInfo => versionOf(file)?.model ?? selectedModel;
  // A build for THIS phone's NPU is listed.
  const npuDriverIssue = liteRtNpuDriverSentence(liteRtPhone);
  const tpuBuildListed = modelFiles.some(f => liteRtNpuSocOf(f.name) !== null && liteRtFileRunsHere(f.name, liteRtPhone));

  // Pre-set the next pending (Download Manager icon) so it fires regardless of
  // how the user dismisses step 9 (button or backdrop tap).

  // Heal the durable vision flag from the authoritative catalog: this screen KNOWS a model is vision (its
  // repo ships an mmproj → modelFiles carry mmProjFile), so persist isVisionModel:true onto any downloaded
  // record that lost it (old link-cleanup bug). The Download Manager has no catalog, so this makes the
  // RECORD the single source both surfaces read — the wrench then shows consistently (device 2026-07-14).
  useEffect(() => {
    for (const f of modelFiles) {
      if (!f.mmProjFile) continue;
      const rec = getDownloadedModel(selectedModel.id, f.name);
      if (rec?.engine === 'llama' && !rec.isVisionModel) {
        modelManager.markVisionModel(rec.id).catch(() => undefined);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedModel.id, modelFiles]);

  const story = useModelStory(selectedModel);
  const best = useMemo(() => devicePicks(ramGB, catalog).find(pick => pick.slot === 'best')?.model, [ramGB, catalog]);
  const standing = modelStanding(selectedModel.id, best?.id);
  const readsPhotos = selectedModel.modelType === 'vision' || selectedModel.tags.includes('vision')
    || modelFiles.some(file => !!file.mmProjFile) || versions.some(version => version.file.liteRTVision);
  const source = [
    selectedModel.author !== 'Unknown' ? `From ${selectedModel.author}` : undefined,
    selectedModel.paramCount ? `${selectedModel.paramCount}B params` : undefined,
    selectedModel.credibility && selectedModel.credibility.source !== 'community' ? CREDIBILITY_LABELS[selectedModel.credibility.source].label : undefined,
    selectedModel.downloads > 0 ? `${formatNumber(selectedModel.downloads)} downloads` : undefined,
    selectedModel.likes > 0 ? `${formatNumber(selectedModel.likes)} ${selectedModel.likes === 1 ? 'like' : 'likes'}` : undefined,
  ].filter(Boolean).join(' · ');

  const storeDownloads = useDownloadStore(state => state.downloads);

  const getFileCardState = (item: ModelFile) => {
    const modelId = modelOf(item).id;
    const modelKey = makeModelKey(modelId, item.name);
    const entry = storeDownloads[modelKey];
    const downloaded = isModelDownloaded(modelId, item.name);
    const downloadedModel = getDownloadedModel(modelId, item.name);
    const needsVisionRepair = checkNeedsVisionRepair(downloadedModel, item);
    const repairingVision = isRepairingVisionModel(`${modelId}/${item.name}`);
    let progress = entry
      ? {
        progress: entry.progress,
        bytesDownloaded: jobBytesDownloaded(entry),
        totalBytes: entry.combinedTotalBytes,
        bytesPerSecond: entry.bytesPerSecond,
        status: entry.status,
      }
      : undefined;

    // For completed downloads, discard if size doesn't match expected
    if (progress && progress.status === 'completed' && progress.bytesDownloaded < item.size) {
      progress = undefined;
    }
    const canCancel   = !!entry && (isActiveStatus(entry.status) || entry.status === 'paused');
    const hasFailed   = entry?.status === 'failed';
    const errorMessage = hasFailed ? (entry?.errorMessage || getUserFacingDownloadMessage(undefined, entry?.errorCode)) : undefined;
    return { downloadKey: modelKey, progress, downloaded, downloadedModel, needsVisionRepair, repairingVision, canCancel, hasFailed, errorMessage };
  };

  // Every file this phone can run, best first for this phone (the recommended quant leads). A vision
  // file's projector downloads and loads with it, so the fit counts both, as the picks and load check do.
  const runnableFiles = modelFiles
    .filter(f => f.size > 0 && !fileExceedsBudget(downloadBytes(f), ramGB, textModelBudget(ramGB)) && liteRtFileRunsHere(f.name, liteRtPhone) && (filterState.quant === 'all' || f.name.includes(filterState.quant)))
    .sort((a, b) => {
      if (selectedModel.id === LITERT_PARENT_ID) return a.size - b.size; // curated: small-first
      // Tier: the preferred download quant (Q4_0 on Android CPU/NPU, else Q4_K_M) → GPU/NPU
      // Q4_0/Q8_0 → rest (CPU fallback). Accelerable tier small-first; others size desc.
      const preferred = preferredDownloadQuants();
      const rank = (f: ModelFile) => {
        const at = preferred.indexOf(f.quantization.toUpperCase());
        if (at >= 0) return at;
        return preferred.length + (isAccelerableQuant(f.quantization) ? 0 : 1);
      };
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return rank(a) === preferred.length ? a.size - b.size : b.size - a.size;
    });
  // The engine first, then that engine's sizes in words; the others wait under "All sizes". The LiteRT collection
  // is a list of models rather than one model's sizes.
  const isCollection = selectedModel.id === LITERT_PARENT_ID;
  const isDownloaded = (file: ModelFile) => isModelDownloaded(modelOf(file).id, file.name);
  const isHere = (file: ModelFile) => isDownloaded(file) || !!storeDownloads[makeModelKey(modelOf(file).id, file.name)];
  const listed = isCollection ? [] : [
    ...[...versions].sort((a, b) => Number(b.leads) - Number(a.leads)).map(version => version.file),
    ...runnableFiles,
  ];
  const groups = engineGroups(listed, { engine: file => chatEngineOfFile(file.name), size: downloadBytes });
  const engines = groups.map(group => group.engine);
  const enginesWith = (matches: (file: ModelFile) => boolean) =>
    groups.filter(group => [...group.choices.map(choice => choice.item), ...group.rest].some(matches)).map(group => group.engine);
  // Our own LiteRT build is the one we timed as faster than the recommended GGUF.
  const fastest = timedFastest(selectedModel.id, hardwareService.timedPhone);
  const recommendedEngine = fastest && engines.includes(fastest) ? fastest
    : versions.some(version => version.model.id === LITERT_PARENT_ID) ? 'litert' : 'llama';
  const opening = openingEngine(engines, { here: enginesWith(isHere), recommended: recommendedEngine });
  const engine = pickedEngine && engines.includes(pickedEngine) ? pickedEngine : opening;
  const group = groups.find(candidate => candidate.engine === engine);
  // The recommended size, and any already here. Every other one waits under "More versions".
  const sizes = group ? [...group.choices.map(choice => choice.item), ...[...group.rest].sort((a, b) => downloadBytes(a) - downloadBytes(b))] : [];
  const recommendedSize = group?.choices.find(choice => choice.word === 'Recommended')?.item;
  const isFirstLook = (file: ModelFile) => file === recommendedSize || isHere(file);
  const leads = groups.map(({ engine: of, choices, rest }) => {
    const lead = choices.find(choice => choice.word === 'Recommended')?.item;
    return { engine: of, bytes: lead ? downloadBytes(lead) : 0, versions: choices.length + rest.length };
  });
  // The one the page opens on leads the list, and stays there while the person looks at the others.
  const stickers = engineStickers(leads, { recommended: recommendedEngine, fastest })
    .map(sticker => ({ ...sticker, bytes: leads.find(lead => lead.engine === sticker.engine)?.bytes }))
    .sort((a, b) => Number(b.engine === opening) - Number(a.engine === opening));
  const titleOf = (file: ModelFile) =>
    group?.choices.find(choice => choice.item === file)?.word ?? bitsLabel(file.quantization) ?? 'Another size';
  const factsOf = (file: ModelFile): string[] => [
    titleOf(file) !== bitsLabel(file.quantization) && !(engine === 'llama' && showAllSizes) ? bitsLabel(file.quantization) : undefined,
    // The format's own name is for someone looking through every version; the first look stays in plain words.
    engine === 'llama' && showAllSizes ? file.quantization : undefined,
    liteRtNpuSocOf(file.name) ? 'Tensor NPU' : undefined,
    file.contextTokens && file.contextTokens < 4096 ? 'Short chats only' : undefined,
    modelFitTier(downloadBytes(file), ramGB, textModelBudget(ramGB)) === 'tight' ? fitLabel('tight') : undefined,
  ].filter((fact): fact is string => !!fact && fact !== 'Unknown');

  const renderFileItem = ({ item, index }: { item: ModelFile; index: number }) => {
    const s = getFileCardState(item);
    const version = versionOf(item);
    const proceedDownload = () => {
      handleDownload(modelOf(item), item);
    };
    const onDownload = buildFileDownloadHandler({ s, fileName: item.name, sizeBytes: item.size, ramGB, proceedDownload, setAlertState });
    const liteRTMeta = version ? undefined : liteRTMetaByFile[item.name];
    const recommended = liteRTMeta ? { pillLabel: 'Recommended', highlightText: liteRTMeta.highlight } : undefined;
    const storeEntry = storeDownloads[s.downloadKey];
    // Retry routes through the single owner (modelDownloadService → textProvider): Android resumes the
    // native row, iOS re-issues from the entry's metadata. The provider owns the platform decision AND
    // the lost-downloadId case (a rehydrated app-killed entry can have no downloadId), so the failed
    // card must render its Retry regardless of downloadId — gating on it here made iOS retry unreachable.
    const failedState = s.hasFailed && s.errorMessage && storeEntry
      ? {
        errorMessage: s.errorMessage,
        bytesDownloaded: storeEntry.bytesDownloaded,
        totalBytes: storeEntry.combinedTotalBytes || storeEntry.totalBytes,
        onRetry: () => { modelDownloadService.retry(uniformDownloadId('text', s.downloadKey)).catch(() => {}); },
        onRemove: () => handleCancelDownload(s.downloadKey),
      }
      : undefined;
    return <ModelCard
        model={{ id: selectedModel.id, name: liteRTMeta?.displayName ?? name, author: modelOf(item).author, credibility: modelOf(item).credibility }}
        file={item} downloadedModel={s.downloadedModel} isDownloaded={s.downloaded}
        capabilities={version || item.name.toLowerCase().endsWith('.gguf') ? {
          ...predictGgufCapabilities({ id: selectedModel.id, name: selectedModel.name, fileName: item.name }),
          vision: version ? !!item.liteRTVision : !!item.mmProjFile,
          predicted: true,
          // The speed badges are facts about the GGUF.
          ...(version ? {} : modelSpeedBadges(selectedModel)),
        } : undefined}
        isDownloading={!!s.progress && !s.hasFailed && s.progress.status !== 'paused' && !isQueuedStatus(s.progress.status)}
        isQueued={isQueuedStatus(s.progress?.status ?? 'completed')}
        isPaused={s.progress?.status === 'paused'}
        downloadProgress={s.progress?.progress}
        downloadBytes={s.progress && !s.hasFailed ? {
          downloaded: s.progress.bytesDownloaded,
          total: s.progress.totalBytes,
          bytesPerSecond: s.progress.bytesPerSecond,
        } : undefined}
        isRepairingVision={s.repairingVision}
        isCompatible={!fileExceedsBudget(downloadBytes(item), ramGB, textModelBudget(ramGB))} testID={`file-card-${index}`}
        title={isCollection ? undefined : titleOf(item)}
        engine={isCollection ? chatEngineOfFile(item.name) : undefined}
        // "Runs well" is the default and goes unsaid; only a tight fit is worth a word on the card.
        facts={factsOf(item)}
        onDownload={onDownload}
        onDelete={s.downloaded ? () => handleDeleteModel(s.downloadedModel?.id ?? `${modelOf(item).id}/${item.name}`) : undefined}
        onRepairVision={s.needsVisionRepair && !s.progress && !s.repairingVision ? () => handleRepairMmProj(selectedModel, item) : undefined}
        onCancel={s.canCancel ? () => handleCancelDownload(s.downloadKey) : undefined}
        onPause={storeEntry?.downloadId && s.progress?.status === 'running' ? () => {
          modelDownloadService.pause(uniformDownloadId('text', s.downloadKey)).catch(error =>
            setAlertState(showAlert('Pause failed', error instanceof Error ? error.message : 'Try again.')),
          );
        } : undefined}
        onResume={storeEntry?.downloadId && s.progress?.status === 'paused' ? () => {
          modelDownloadService.resume(uniformDownloadId('text', s.downloadKey)).catch(error =>
            setAlertState(showAlert('Resume failed', error instanceof Error ? error.message : 'Try again.')),
          );
        } : undefined}
        compact
        recommended={recommended}
        supportsAcceleration={isAccelerableQuant(item.quantization) || !!version || !!liteRTMeta}
        failedState={failedState}
      />;
  };

  // Scrolls with the sizes: fixed above them, it left the list a 30-pixel strip in landscape.
  const intro = (
    <View style={styles.detailIntro}>
      {!isCollection && <ModelStoryCard story={story} readsPhotos={readsPhotos} paramsBillion={selectedModel.paramCount} source={source} bestHere={standing === 'best-here'}
        smarter={best && standing === 'smarter-one-runs' ? { name: best.name, onOpen: () => onOpenModel(best) } : undefined} />}
      {isCollection && <Card style={styles.modelInfoCard}>
        <View style={styles.authorRow}>
          {selectedModel.author !== 'Unknown' && <Text style={styles.modelAuthor}>{selectedModel.author}</Text>}
          {selectedModel.credibility && (selectedModel.credibility.source === 'official' || selectedModel.credibility.source === 'verified-quantizer') && (
            <MaterialIcon
              name="verified"
              size={14}
              color={colors.primary}
              accessibilityLabel={CREDIBILITY_LABELS[selectedModel.credibility.source].label}
            />
          )}
          {selectedModel.credibility?.source === 'lmstudio' && (
            <View style={[styles.credibilityBadge, { backgroundColor: `${CREDIBILITY_LABELS[selectedModel.credibility.source].color}25` }]}>
              {selectedModel.credibility.source === 'lmstudio' && <Text style={[styles.credibilityIcon, { color: CREDIBILITY_LABELS[selectedModel.credibility.source].color }]}>★</Text>}
              <Text style={[styles.credibilityText, { color: CREDIBILITY_LABELS[selectedModel.credibility.source].color }]}>
                {CREDIBILITY_LABELS[selectedModel.credibility.source].label}
              </Text>
            </View>
          )}
        </View>
        <Text style={styles.modelDescription}>{selectedModel.description}</Text>
        {(selectedModel.downloads > 0 || selectedModel.likes > 0) && (
          <View style={styles.modelStats}>
            {selectedModel.downloads > 0 && (
              <Text style={styles.statText}>{formatNumber(selectedModel.downloads)} downloads</Text>
            )}
            {selectedModel.likes > 0 && (
              <Text style={styles.statText}>{formatNumber(selectedModel.likes)} {selectedModel.likes === 1 ? 'like' : 'likes'}</Text>
            )}
          </View>
        )}
      </Card>}
      {selectedModel.id === LITERT_PARENT_ID && Platform.OS === 'android' && (npuDriverIssue !== null || DeviceInfo.getModel().toLowerCase().includes('pixel 10')) && (
        <Card style={styles.deviceBanner}>
          <Icon name="info" size={14} color={colors.trending} />
          <Text style={styles.deviceBannerText}>{npuDriverIssue
            ? `${npuDriverIssue} Until then, models run on the CPU.`
            : !tpuBuildListed
            ? 'GPU acceleration is not yet supported on Pixel 10. Models will run on CPU. Support coming soon.'
            : "Pixel 10 can't run LiteRT models on its GPU. Tensor NPU builds run on the NPU; the other files run on the CPU."}</Text>
        </Card>
      )}
      {!isLoadingFiles && engine && (engines.length > 1 || looking) && (
        <EngineSwitch stickers={stickers} current={engine} here={enginesWith(isDownloaded)} looking={looking} onChange={setPickedEngine} />
      )}
      <View style={styles.sizesHeading}>
        <Text style={styles.sizesTitle}>{isCollection ? 'Models' : showAllSizes ? 'Every version' : 'Your download'}</Text>
        {!isLoadingFiles && !looking && engine && engines.length === 1 && <EngineTag engine={engine} />}
      </View>
    </View>
  );

  const shownFiles = isCollection ? runnableFiles : sizes.filter(file => showAllSizes || isFirstLook(file));
  const noFiles = filesUnreachable ? (
    <Card style={styles.emptyCard}>
      <Text style={styles.emptyText}>Couldn't reach Hugging Face to list this model's sizes. Check your connection.</Text>
      <Button title="Try again" variant="secondary" onPress={() => handleSelectModel(selectedModel)} testID="model-files-retry" />
    </Card>
  ) : <Card style={styles.emptyCard}><Text style={styles.emptyText}>No compatible files found for this model.</Text></Card>;
  const emptyList = isLoadingFiles
    ? <View style={styles.loadingContainer}><LoadingDots color={colors.primary} size={8} /></View>
    : noFiles;

  return (
    <View testID="model-detail-screen" style={styles.flex1}>
      <ScreenHeader
        title={name}
        onBack={onBack}
        testID="model-detail-header"
      />
      <FlatList
        {...LIST_CLIPPING_PROPS}
        ListHeaderComponent={intro}
        data={isLoadingFiles ? [] : shownFiles}
        renderItem={renderFileItem}
        keyExtractor={item => item.name}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={emptyList}
        ListFooterComponent={!isLoadingFiles && group && sizes.some(file => !isFirstLook(file)) ? (
          <TouchableOpacity style={styles.allSizes} onPress={() => setShowAllSizes(v => !v)} testID="all-files-toggle" accessibilityRole="button">
            <Text style={styles.allSizesText}>{showAllSizes ? 'Fewer versions' : 'More versions'}</Text>
          </TouchableOpacity>
        ) : null}
      />
      {/* The Models screen shows this view's alerts; a second CustomAlert here opened every alert twice. */}
    </View>
  );
};

/** The quick filter that matches the filters in use, or none once someone has set up their own. */
function quickFilterOf({ sort, type }: FilterState): QuickFilter | undefined {
  if (type === 'all') return sort === 'recommended' ? 'smartest' : sort === 'size' ? 'small' : undefined;
  return type === 'vision' && sort === 'recommended' ? 'photos' : undefined;
}

/** What a file costs the phone: its weights plus the vision projector that comes with it. */
const downloadBytes = (file: ModelFile): number => file.size + (file.mmProjFile?.size ?? 0);

interface ModelListItemProps {
  item: ModelInfo; index: number; focusTrigger: number;
  isDownloaded: boolean; isActive?: boolean; isTrending: boolean; onPress: () => void;
  /** Another row reads the same: say who published this one. */
  sharesName?: boolean;
  onDownload?: () => void;
  /** The row's place in the grouped list: flat, with the group's corners on the end rows. */
  rowStyle?: StyleProp<ViewStyle>;
}
/** A model card as a row of the grouped list: no box of its own (the group draws the surface). */
const ModelListItem: React.FC<ModelListItemProps> = ({ item, index, focusTrigger, isDownloaded, isActive, isTrending, sharesName, onPress, onDownload, rowStyle }) => {
  const { isCompatible, incompatibleReason } = getTextModelCompatibility(item);
  const isLiteRTParent = item.id === LITERT_PARENT_ID;
  const recommended = isLiteRTParent ? LITERT_PARENT_RECOMMENDED : undefined;
  // Aggregate ALL in-flight entries for this model (main+mmproj / grouped LiteRT) into
  // cumulative progress/bytes + a download count, so the card shows total, not one entry.
  const downloads = useDownloadStore(s => s.downloads);
  const agg = React.useMemo(() => aggregateActiveDownloads(downloads, item.id), [downloads, item.id]);
  // Strip files for the LiteRT parent so ModelCard skips the size-range / "N files"
  // badges (curated chips cover it); the original item still flows through onPress.
  // A model we can speak for says what it is good at; the badges are on its page. One we can't keeps its facts.
  const story = isLiteRTParent ? undefined : modelStory(item.id, item.madeFrom);
  const words = story && story.kind !== 'unknown' ? HELPER_WORDS[story.level] : undefined;
  const readsPhotos = item.modelType === 'vision' || item.tags.includes('vision');
  const speed = modelSpeedBadges(item);
  // A smarter model listed under this phone's best one says why it isn't the best.
  const tight = !isLiteRTParent && phoneFit(item.id, hardwareService.getTotalMemoryGB()) === 'tight';
  const cardWords = !story || !words ? undefined : story.kind === 'changed'
    ? { description: `Based on ${story.original}`, facts: [] }
    : { description: readsPhotos ? words.goodForWithPhotos : words.goodFor, facts: [words.name, ...(speed.mtp || speed.moeActiveB ? ['Faster replies'] : [])] };
  const capabilities = isLiteRTParent || cardWords ? undefined : {
    ...predictGgufCapabilities({ id: item.id, name: item.name }),
    vision: item.modelType === 'vision',
    predicted: true,
    ...speed,
  };
  const cardModel = isLiteRTParent ? { ...item, files: undefined }
    : cardWords ? { ...item, description: cardWords.description, paramCount: undefined, modelType: undefined } : item;
  return <AnimatedEntry index={index} staggerMs={30} trigger={focusTrigger}><ModelCard model={cardModel} isDownloaded={isDownloaded} isActive={isActive} isDownloading={agg.downloading} isQueued={agg.queued} downloadProgress={agg.progress} downloadBytes={agg.bytes} downloadCount={agg.count} isCompatible={isCompatible} incompatibleReason={incompatibleReason} onPress={isCompatible ? onPress : undefined} onDownload={isCompatible ? onDownload : undefined} testID={`model-card-${index}`} compact facts={[...(cardWords?.facts ?? []), ...(tight ? ['Tight on this phone'] : []), ...(sharesName ? [`From ${item.author}`] : []), ...modelFactChips(item)]} downloadSizeBytes={isLiteRTParent ? undefined : catalogDownloadBytes(item.id)} isTrending={isTrending} recommended={recommended} supportsAcceleration={!isLiteRTParent && modelSupportsNpuGpu(item)} capabilities={capabilities} style={rowStyle} /></AnimatedEntry>;
};

function applyBackNavigation(setSelectedModel: (m: ModelInfo | null) => void, setModelFiles: (f: ModelFile[]) => void): void {
  setSelectedModel(null);
  setModelFiles([]);
}

interface SortPanelProps {
  filterState: FilterState;
  setSortOption: (s: SortOption) => void;
  styles: ReturnType<typeof createStyles>;
  colors: ReturnType<typeof useTheme>['colors'];
}
const SortPanel: React.FC<SortPanelProps> = ({ filterState, setSortOption, styles, colors }) => (
  <View style={styles.filterExpandedContent}>
    <View style={styles.filterChipWrap}>
      {SORT_OPTIONS.map(option => (
        <TouchableOpacity key={option.key} style={[styles.filterChip, filterState.sort === option.key && styles.filterChipActive]} onPress={() => setSortOption(option.key)}>
          <Icon name={option.icon} size={12} color={filterState.sort === option.key ? colors.primary : colors.textSecondary} />
          <Text style={[styles.filterChipText, filterState.sort === option.key && styles.filterChipTextActive]}>{option.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  </View>
);

const MODEL_TILE_MIN = 380;

export const TextModelsTab: React.FC<Props> = (props) => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const {
    searchQuery, setSearchQuery, isLoading, isRefreshing, hasSearched, searchUnreachable,
    selectedModel, setSelectedModel, modelFiles, setModelFiles, isLoadingFiles, filesUnreachable,
    filterState, textFiltersVisible, setTextFiltersVisible,
    filteredResults, recommendedAsModelInfo, trendingAsModelInfo, ramGB,
    hasActiveFilters, downloadedModels,
    setAlertState, focusTrigger,
    handleSearch, handleRefresh, handleImportLocalModel, isImporting, handleSelectModel, handleDownload, handleRepairMmProj, handleCancelDownload, handleDeleteModel,
    clearFilters, toggleFilterDimension, toggleOrg,
    setEngineFilter, setTypeFilter, setSourceFilter, setSizeFilter, setQuantFilter, setSortOption,
    isModelDownloaded, getDownloadedModel, isRepairingVisionModel, onboarding = false,
  } = props;
  const liteRTEntries = useCuratedLiteRTEntries();
  const liteRTModel = useMemo(() => liteRTRecommendedModel(liteRTEntries), [liteRTEntries]);
  const catalog = useWithRemoteCatalog('models', CATALOG);
  // Asked for the smallest or the ones that read photos, the list answers that alone, picks included.
  const quickFilter: QuickFilter | undefined = quickFilterOf(filterState);
  const picksShown = quickFilter === 'smartest' || quickFilter === undefined;
  const pickQuickFilter = (choice: QuickFilter) => {
    setSortOption(choice === 'small' ? 'size' : 'recommended');
    setTypeFilter(choice === 'photos' ? 'vision' : 'all');
  };
  // The picks are shown once, above; the list below holds the other models.
  const activeTextModelId = useAppStore(state => state.activeModelId);
  const moreModels = React.useMemo(() => {
    const pickIds = new Set(devicePicks(ramGB, catalog).map(pick => pick.model.id));
    return picksShown ? recommendedAsModelInfo.filter(model => !pickIds.has(model.id)) : recommendedAsModelInfo;
  }, [recommendedAsModelInfo, ramGB, catalog, picksShown]);
  // A pick is a model like any other: its page has its engines and sizes.
  const openPick = (pick: { id: string; name: string }) => handleSelectModel(recommendedAsModelInfo.find(model => model.id === pick.id)
    ?? { id: pick.id, name: pick.name, author: pick.id.split('/')[0] ?? '', description: '', downloads: 0, likes: 0, tags: [], lastModified: '', files: [] });
  const hasNonSortActiveFilters = hasNonSortFilters(filterState);
  const isSortActive = filterState.sort !== 'recommended';
  const sortToggleActive = isSortActive || filterState.expandedDimension === 'sort';
  const filterToggleActive = textFiltersVisible || hasNonSortActiveFilters;

  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { wide, width } = useWideLayout();
  // A tile is at least ~380pt wide, so a DeX window or an iPad in landscape gets three or more.
  const modelColumns = Math.max(2, Math.floor(width / MODEL_TILE_MIN));
  const liteRtPhone = useLiteRtPhone();

  const downloadRecommendedFile = async (item: ModelInfo) => {
    const files = await fetchModelFiles([item]);
    const file = files[item.id]?.[0];
    if (!file) {
      setAlertState(showAlert('Download unavailable', 'No compatible file was found.'));
      return;
    }
    await handleDownload(item, file);
  };

  // The LiteRT card shows only when one of its files fits this phone: on a 4 GB phone both are too big,
  // and the card opened onto "No compatible files found" with nothing to do there.
  const liteRTFits = liteRTModel.files.some(f => f.size > 0 && liteRtFileRunsHere(f.name, liteRtPhone) && !fileExceedsBudget(downloadBytes(f), ramGB, textModelBudget(ramGB)));
  // A search lists our card first when it names the card or a build in it, as it does every other curated model.
  // Filtering by LiteRT names it too; any other filter is about models it is not.
  const onlyLiteRT = filterState.engine === 'litert' && !hasNonSortFilters({ ...filterState, engine: 'all' });
  const liteRTNamed = !hasSearched || ((!hasActiveFilters || onlyLiteRT) && searchNames(searchQuery, [liteRTModel.name, 'Gemma 4 LiteRT', liteRTModel.description ?? '', ...liteRTEntries.map(e => e.displayName)]));
  // Both phones list it: on an iPhone the builds are also on each model's own page, but nobody looks for an engine there.
  const liteRTRow = !onboarding && isLiteRTAvailable() && liteRTFits && liteRTNamed ? [liteRTModel] : [];
  const found = hasSearched ? filteredResults : moreModels;
  // The LiteRT card holds several models, so it has no place of its own in a sorted list.
  const listData = hasSearched && picksShown ? [...liteRTRow, ...found] : [...found, ...liteRTRow];
  const sharedNames = new Set(listData.map(model => model.name).filter((name, at, all) => all.indexOf(name) !== at));
  const renderModelItem = ({ item, index }: { item: ModelInfo; index: number }) => {
    const directDownload = onboarding
      ? () => { downloadRecommendedFile(item).catch(() => undefined); }
      : undefined;
    // A disk scan can restore a file under a recovered_ id. The detail rows
    // recognize it by filename, so the family row must use those same files.
    const isFamilyFile = (model: { id: string; fileName: string }) =>
      model.id.startsWith(`${item.id}/`) || item.files.some(file => file.name === model.fileName);
    const isDownloaded = downloadedModels.some(isFamilyFile);
    // The model you talk to is marked "In use" on its row, the same way every other kind marks it.
    const isActive = downloadedModels.some(model => model.id === activeTextModelId && isFamilyFile(model));
    // Wide: each model is its own tile in a grid; a phone keeps the one grouped list.
    const row = (
      <ModelListItem item={item} index={index} focusTrigger={focusTrigger} isDownloaded={isDownloaded} isActive={isActive} isTrending={trendingAsModelInfo.some(t => t.id === item.id)} sharesName={sharedNames.has(item.name)} onPress={directDownload ?? (() => handleSelectModel(item))} onDownload={directDownload} rowStyle={wide ? [GROUPED_CARD_ROW, styles.modelTile] : [GROUPED_CARD_ROW, listGroupRowEnds(index, listData.length)]} />
    );
    // A fixed share of the row, so a last row with fewer models keeps its tiles the same size.
    return wide ? <View style={[styles.tileCell, { width: `${100 / modelColumns}%` }]}>{row}</View> : row;
  };

  const onboardingLiteRTCards = onboarding && Platform.OS === 'android'
    ? buildCuratedLiteRTFiles(liteRTEntries).filter(file => liteRtFileRunsHere(file.name, liteRtPhone)).map((file, index) => {
        const entry = getCuratedLiteRTEntry(file.name);
        const model = { ...liteRTModel, name: entry?.displayName ?? file.name };
        const proceedDownload = () => { handleDownload(model, file); };
        const onDownload = buildFileDownloadHandler({
          s: { downloaded: false, progress: undefined, hasFailed: false },
          fileName: file.name,
          sizeBytes: file.size,
          ramGB,
          proceedDownload,
          setAlertState,
        });
        return (
          <ModelCard
            key={file.name}
            compact
            model={model}
            file={file}
            recommended={{ pillLabel: 'Recommended' }}
            supportsAcceleration
            testID={`onboarding-litert-model-${index}`}
            onPress={onDownload}
            onDownload={onDownload}
          />
        );
      })
    : null;

  const onBack = () => applyBackNavigation(setSelectedModel, setModelFiles);

  if (selectedModel) {
    return (
      <ModelDetailView
        // A new model starts its page afresh: its own engine choice, its own sizes, from the top.
        key={selectedModel.id}
        selectedModel={selectedModel}
        modelFiles={modelFiles}
        isLoadingFiles={isLoadingFiles}
        filesUnreachable={filesUnreachable}
        handleSelectModel={handleSelectModel}
        onOpenModel={openPick}
        filterState={filterState}
        ramGB={ramGB}
        setAlertState={setAlertState}
        onBack={onBack}
        getDownloadedModel={getDownloadedModel}
        isModelDownloaded={isModelDownloaded}
        isRepairingVisionModel={isRepairingVisionModel}
        handleDownload={handleDownload}
        handleRepairMmProj={handleRepairMmProj}
        handleCancelDownload={handleCancelDownload}
        handleDeleteModel={handleDeleteModel}
      />
    );
  }

  return (
    <>
      <ListSearchBar
        placeholder="Search models"
        clearLabel="Clear model search"
        value={searchQuery}
        onChangeText={setSearchQuery}
        onSubmitEditing={handleSearch}
        testID="search-input"
        barTestID="text-model-search-row"
      >
        <TouchableOpacity
          style={[styles.filterToggle, sortToggleActive && styles.filterToggleActive]}
          onPress={() => toggleFilterDimension('sort')}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          testID="sort-pill"
          accessibilityRole="button"
          accessibilityLabel="Sort models"
        >
          {/* One sort glyph: the chosen option's own icon (a bolt for Fastest) read as "fast", not "sort" (hand test 69). */}
          <Icon name="bar-chart-2" size={14} color={sortToggleActive ? colors.primary : colors.textMuted} style={styles.sortGlyph} />
          {isSortActive && <View style={styles.filterDot} />}
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.filterToggle, filterToggleActive && styles.filterToggleActive]}
          onPress={() => setTextFiltersVisible(v => !v)}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          testID="text-filter-toggle"
          accessibilityRole="button"
          accessibilityLabel="Filter models"
          accessibilityState={{ expanded: filterToggleActive }}
        >
          <Icon name="sliders" size={14} color={filterToggleActive ? colors.primary : colors.textMuted} />
          {hasNonSortActiveFilters && <View style={styles.filterDot} />}
        </TouchableOpacity>
        {!onboarding && (
          <TouchableOpacity
            style={styles.filterToggle}
            onPress={handleImportLocalModel}
            disabled={isImporting}
            accessibilityRole="button"
            accessibilityLabel="Import local file"
            testID="import-local-model"
          >
            <Icon name="upload" size={14} color={colors.textMuted} />
          </TouchableOpacity>
        )}
      </ListSearchBar>

      <ModelQuickFilters current={quickFilter} onPick={pickQuickFilter} />

      {filterState.expandedDimension === 'sort' && <SortPanel filterState={filterState} setSortOption={setSortOption} styles={styles} colors={colors} />}

      {textFiltersVisible && (
        <TextFiltersSection
          filterState={filterState}
          hasActiveFilters={hasNonSortActiveFilters}
          clearFilters={clearFilters}
          toggleFilterDimension={toggleFilterDimension}
          toggleOrg={toggleOrg}
          setEngineFilter={setEngineFilter}
          setTypeFilter={setTypeFilter}
          setSourceFilter={setSourceFilter}
          setSizeFilter={setSizeFilter}
          setQuantFilter={setQuantFilter}
        />
      )}

      {isLoading ? (
        <View style={styles.loadingContainer}>
          <LoadingDots color={colors.primary} size={8} />
          <Text style={styles.loadingText}>Loading models...</Text>
        </View>
      ) : (
        <FlatList
          {...LIST_CLIPPING_PROPS}
          // A wide window lays models out as tiles across the width (columns change the list's shape,
          // so the key remounts it when the window crosses the breakpoint).
          key={wide ? `grid-${modelColumns}` : 'list'}
          numColumns={wide ? modelColumns : 1}
          columnWrapperStyle={wide ? styles.tileRow : undefined}
          data={listData}
          renderItem={renderModelItem}
          ItemSeparatorComponent={wide ? undefined : ListGroupSeparator}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.listContent}
          testID="models-list"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={colors.primary} />}
          ListHeaderComponent={hasSearched ? null : (
            <>
              {picksShown && <DevicePicksRow ramGB={ramGB} onChat={() => navigation.navigate('Chat', {})} onOpen={openPick} />}
              <BoostPromoCard surface="models" />
              {picksShown && moreModels.length > 0 && <Text style={styles.recommendedTitle}>More models</Text>}
              {onboardingLiteRTCards}
            </>
          )}
          ListEmptyComponent={
            <Card style={styles.emptyCard}>
              <Text style={styles.emptyText}>{getEmptyText(hasSearched, hasActiveFilters, searchUnreachable)}</Text>
            </Card>
          }
        />
      )}
    </>
  );
};
