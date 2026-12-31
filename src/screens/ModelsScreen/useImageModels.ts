import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { t } from '@offgrid/i18n';
import { AlertState, hideAlert, showAlert } from '../../components/CustomAlert';
import { useAppStore } from '../../stores';
import { useDownloadStore } from '../../stores/downloadStore';
import { useModelCatalogStore } from '../../stores/modelCatalogStore';
import { makeImageModelKey } from '../../utils/modelKey';
import { modelManager, hardwareService, backgroundDownloadService } from '../../services';
import { fetchAvailableModels, getOfferedSDImageModels, getRecommendedSDImageModels, searchSDImageModels, HFImageModel, guessStyle } from '../../services/huggingFaceModelBrowser';
import { fetchAvailableCoreMLModels } from '../../services/coreMLModelBrowser';
import { ImageModelRecommendation } from '../../types';
import { BackendFilter, ImageFilterDimension, ImageModelDescriptor } from './types';
import { hfModelToDescriptor, isPickableImageModel, matchesSdVersionFilter } from './utils';
import { imagePicks } from './ImagePicksRow';
import { imageModelFitsPhone, imageModelFreeMemory, isImageModelWorthPicking } from '../../services/imageModelMemory';
import { cancelSyntheticImageDownload } from '../../services/imageDownloadActions';
import { startImageModelDownload as downloadImageModel, type ImageDownloadDeps } from '../../services/imageModelDownloadOwner';
import { resumeImageDownload } from './imageDownloadResume';

/** How long an image model search may take before it gives up with a message. */
export const SD_SEARCH_DEADLINE_MS = 15_000;

export function useImageModels(setAlertState: (s: AlertState) => void) {
  const [availableHFModels, setAvailableHFModels] = useState<HFImageModel[]>([]);
  const [hfModelsLoading, setHfModelsLoading] = useState(false);
  const [hfModelsError, setHfModelsError] = useState<string | null>(null);
  const [backendFilter, setBackendFilter] = useState<BackendFilter>('all');
  const [styleFilter, setStyleFilter] = useState<string>('all');
  const [sdVersionFilter, setSdVersionFilter] = useState<string>('all');
  const [imageFilterExpanded, setImageFilterExpanded] = useState<ImageFilterDimension>(null);
  const [imageSearchQuery, setImageSearchQuery] = useState('');
  const [imageFiltersVisible, setImageFiltersVisible] = useState(false);
  const [sdSearchModels, setSDSearchModels] = useState<HFImageModel[]>([]);
  const [sdSearchLoading, setSDSearchLoading] = useState(false);
  const [sdSearchError, setSDSearchError] = useState<string | null>(null);
  const [sdSearchRevision, setSDSearchRevision] = useState(0);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setSDSearchModels([]);
    setSDSearchError(null);
    const query = imageSearchQuery.trim();
    if (!query) { setSDSearchLoading(false); return; }
    setSDSearchLoading(true);
    // A search that never answers must not spin forever (hand test 19): it ends at a deadline with a line.
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, SD_SEARCH_DEADLINE_MS);
    const timer = setTimeout(() => {
      searchSDImageModels(query, controller.signal)
        .then(models => { if (current) setSDSearchModels(models); })
        .catch(error => {
          if (!current) return;
          setSDSearchError(timedOut
            ? 'Search took too long. Check your connection and try again.'
            : error.message ?? 'Image search failed. Try again.');
        })
        .finally(() => { clearTimeout(deadline); if (current) setSDSearchLoading(false); });
    }, 300);
    return () => { current = false; controller.abort(); clearTimeout(timer); clearTimeout(deadline); };
  }, [imageSearchQuery, sdSearchRevision]);

  const [imageRec, setImageRec] = useState<ImageModelRecommendation | null>(null);
  const [userChangedBackendFilter, setUserChangedBackendFilter] = useState(false);
  // The recommendation arrives after mount; it reads the person's latest choice, not the mount-time one.
  const userChangedBackendFilterRef = useRef(false);
  useEffect(() => { userChangedBackendFilterRef.current = userChangedBackendFilter; }, [userChangedBackendFilter]);
  const [showRecommendedOnly, setShowRecommendedOnly] = useState(true);
  const [showRecHint, setShowRecHint] = useState(true);

  const {
    downloadedImageModels, setDownloadedImageModels, addDownloadedImageModel,
    activeImageModelId, setActiveImageModelId,
  } = useAppStore();
  const downloads = useDownloadStore((s) => s.downloads);
  const resumingDownloadKeysRef = useRef<Set<string>>(new Set());

  const makeDeps = (): ImageDownloadDeps => ({
    addDownloadedImageModel,
    activeImageModelId,
    setActiveImageModelId,
    setAlertState,
  });

  const loadDownloadedImageModels = useCallback(async () => {
    const models = await modelManager.getDownloadedImageModels();
    setDownloadedImageModels(models);
  }, [setDownloadedImageModels]);

  const loadHFModels = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setSDSearchRevision(value => value + 1);
    setHfModelsLoading(true); setHfModelsError(null);
    try {
      if (Platform.OS === 'ios') {
        const coremlModels = await fetchAvailableCoreMLModels(forceRefresh);
        setAvailableHFModels([...getOfferedSDImageModels(), ...coremlModels.map(m => ({
          id: m.id, name: m.name, displayName: m.displayName, backend: 'coreml' as any,
          fileName: m.fileName, downloadUrl: m.downloadUrl, size: m.size, repo: m.repo,
          _coreml: true, _coremlFiles: m.files,
          _coremlAttentionVariant: m.attentionVariant,
        }))]);
      } else {
        const socInfo = await hardwareService.getSoCInfo();
        setAvailableHFModels([...getOfferedSDImageModels(), ...await fetchAvailableModels(forceRefresh, { skipQnn: !socInfo.hasNPU })]);
      }
    } catch (error: any) {
      setHfModelsError(error?.message || 'Failed to fetch models');
    } finally {
      setHfModelsLoading(false);
    }
  }, []);

  // A remote catalog update can add a Core ML repo or an sd.cpp model: reload a list already shown.
  const remoteCoreML = useModelCatalogStore(s => s.remote.coreml);
  const remoteModels = useModelCatalogStore(s => s.remote.models);
  useEffect(() => {
    if (availableHFModels.length > 0) loadHFModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteCoreML, remoteModels]);

  useEffect(() => {
    const init = async () => {
      const downloaded = await modelManager.getDownloadedImageModels();
      setDownloadedImageModels(downloaded);
    };
    init();
  }, [setDownloadedImageModels]);

  useEffect(() => {
    const processingEntries = Object.values(downloads).filter(
      entry => entry.modelType === 'image' && entry.status === 'processing',
    );
    if (processingEntries.length === 0) return;

    let cancelled = false;
    const resumeProcessingDownloads = async () => {
      const latestDownloaded = await modelManager.getDownloadedImageModels();
      if (cancelled) return;
      const downloadedIds = new Set(latestDownloaded.map(m => m.id));
      const deps = makeDeps();

      for (const entry of processingEntries) {
        if (cancelled) return;
        if (resumingDownloadKeysRef.current.has(entry.modelKey)) continue;

        const modelId = entry.modelId.replace('image:', '');
        if (downloadedIds.has(modelId)) {
          useDownloadStore.getState().remove(entry.modelKey);
          continue;
        }

        // Restored image downloads can finish after mount and transition
        // running -> processing via the global download hook. Re-run the same
        // finalize path here so unzip/register isn't missed after relaunch.
        resumingDownloadKeysRef.current.add(entry.modelKey);
        resumeImageDownload(entry, deps)
          .catch(() => {})
          .finally(() => {
            resumingDownloadKeysRef.current.delete(entry.modelKey);
          });
      }
    };

    resumeProcessingDownloads();
    return () => { cancelled = true; };
    // makeDeps intentionally omitted: it is recreated each render and current store
    // values are read when resumeProcessingDownloads runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads]);

  useEffect(() => {
    let cancelled = false;
    // The phone's real memory first: until it is read, the total is a 4 GB guess that would hide models.
    hardwareService.getDeviceInfo().catch(() => undefined).then(() => hardwareService.getImageModelRecommendation()).then(rec => {
      if (cancelled) return;
      setImageRec(rec);
      if (!userChangedBackendFilterRef.current && Platform.OS !== 'ios') {
        let filter: 'qnn' | 'mnn' | 'all';
        if (rec.recommendedBackend === 'qnn') filter = 'qnn';
        else if (rec.recommendedBackend === 'mnn') filter = 'mnn';
        else filter = 'all';
        setBackendFilter(filter);
      }
    });
    return () => { cancelled = true; };
    // Mount-only: fetches the hardware recommendation once; the person's filter choice is read from the ref.
  }, []);

  const clearImageFilters = useCallback(() => {
    setBackendFilter('all'); setUserChangedBackendFilter(true);
    setStyleFilter('all'); setSdVersionFilter('all'); setImageFilterExpanded(null);
  }, []);

  // sd.cpp models that fit this phone sit after the device's fastest engine (QNN/MNN, Core ML).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- remoteModels: a catalog check can add one
  const sdRecommended = useMemo(() => getRecommendedSDImageModels(hardwareService.getTotalMemoryGB()), [remoteModels]);
  const isRecommendedModel = useCallback((model: HFImageModel): boolean => {
    if (!imageRec || !imageModelFitsPhone(model) || !isImageModelWorthPicking(model)) return false;
    // sd.cpp runs on every phone; it is recommended when the catalog says it fits this one.
    if (model.backend === 'sd') return sdRecommended.some(candidate => candidate.id === model.id);
    if (model.backend !== imageRec.recommendedBackend && imageRec.recommendedBackend !== 'all') return false;
    if (imageRec.qnnVariant && model.variant) return model.variant.includes(imageRec.qnnVariant);
    if (imageRec.recommendedModels?.length) {
      const fields = [model.name, model.repo, model.id].map(s => s.toLowerCase());
      return imageRec.recommendedModels.some(p => fields.some(f => f.includes(p)));
    }
    return true;
  }, [imageRec, sdRecommended]);

  const allHFModels = useMemo(
    () => [...new Map([...availableHFModels, ...sdRecommended, ...sdSearchModels].map(model => [model.id, model])).values()],
    [availableHFModels, sdRecommended, sdSearchModels],
  );
  const filteredHFModels = useMemo(() => {
    const query = imageSearchQuery.toLowerCase().trim();
    const searchedIds = new Set(sdSearchModels.map(model => model.id));
    const filtered = allHFModels.filter(m => {
      if (!query && showRecommendedOnly && imageRec && !isRecommendedModel(m)) return false;
      // The automatic QNN/MNN filter does not hide sd.cpp models; a filter the person picks does.
      const automaticFilter = !userChangedBackendFilter && m.backend === 'sd';
      if ((!query || userChangedBackendFilter) && backendFilter !== 'all' && m.backend !== backendFilter && !automaticFilter) return false;
      if (styleFilter !== 'all' && guessStyle(m.name) !== styleFilter) return false;
      if (!matchesSdVersionFilter(m.name, sdVersionFilter)) return false;
      return !query || searchedIds.has(m.id) || m.displayName.toLowerCase().includes(query) || m.name.toLowerCase().includes(query);
    });
    if (!showRecommendedOnly) filtered.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return filtered;
  }, [allHFModels, sdSearchModels, userChangedBackendFilter, backendFilter, styleFilter, sdVersionFilter, imageSearchQuery, imageRec, isRecommendedModel, showRecommendedOnly]);

  const hasActiveImageFilters = backendFilter !== 'all' || styleFilter !== 'all' || sdVersionFilter !== 'all';
  const imageRecommendation = imageRec?.bannerText ?? 'Loading recommendation...';

  const handleDownloadImageModel = async (modelInfo: ImageModelDescriptor): Promise<void> => {
    if (!imageRec || imageModelFitsPhone(modelInfo)) return downloadImageModel(modelInfo, makeDeps());
    // Drawing would refuse this model for memory. Say so before the download, with the quickest one that fits.
    const fitting = imagePicks(allHFModels.filter(model => isPickableImageModel(model, imageRec)), hardwareService.getTotalMemoryGB(), isRecommendedModel).at(-1)?.item;
    const { needsGB, hasGB } = imageModelFreeMemory(modelInfo);
    const start = (model: ImageModelDescriptor) => () => {
      setAlertState(hideAlert());
      downloadImageModel(model, makeDeps()).catch(() => undefined);
    };
    const installed = !!fitting && downloadedImageModels.some(model => model.id === fitting.id);
    setAlertState(showAlert(
      t('This model may not run'),
      `${t('{0} needs about {1} GB of free memory. This phone usually has about {2} GB.', modelInfo.name, needsGB, hasGB)} ${
        fitting ? t('{0} fits.', fitting.displayName) : t('No picture model fits that.')}`,
      [
        ...(fitting && !installed ? [{ text: t('Download {0}', fitting.displayName), style: 'primary' as const, onPress: start(hfModelToDescriptor(fitting)) }] : []),
        { text: t('Download Anyway'), onPress: start(modelInfo) },
        { text: t('Cancel'), style: 'cancel' as const },
      ],
    ));
  };

  // Cancel by reading the store entry's downloadId; for synthetic multifile
  // ids the native cancel is a no-op (downloadFileTo is in-process), but
  // the store remove is what matters for UI.
  const handleCancelImageDownload = async (modelId: string) => {
    const modelKey = makeImageModelKey(modelId);
    const entry = useDownloadStore.getState().downloads[modelKey];
    if (!entry) return;
    useDownloadStore.getState().remove(modelKey);
    if (!entry.downloadId) return;
    if (entry.downloadId.startsWith('image-multi:')) {
      await cancelSyntheticImageDownload(modelId).catch(() => {});
      return;
    }
    await backgroundDownloadService.cancelDownload(entry.downloadId).catch(() => {});
  };

  return {
    // The fetched engine catalog (QNN/MNN or Core ML), apart from the sd.cpp catalog entries always listed.
    hfCatalogLoaded: availableHFModels.length > 0,
    availableHFModels: allHFModels, hfModelsLoading: hfModelsLoading || sdSearchLoading, hfModelsError: imageSearchQuery.trim() ? sdSearchError : hfModelsError,
    backendFilter, setBackendFilter,
    styleFilter, setStyleFilter,
    sdVersionFilter, setSdVersionFilter,
    imageFilterExpanded, setImageFilterExpanded,
    imageSearchQuery, setImageSearchQuery,
    imageFiltersVisible, setImageFiltersVisible,
    imageRec, showRecommendedOnly, setShowRecommendedOnly,
    showRecHint, setShowRecHint,
    downloadedImageModels,
    hasActiveImageFilters, filteredHFModels, imageRecommendation,
    loadHFModels, loadDownloadedImageModels,
    clearImageFilters, isRecommendedModel, handleDownloadImageModel,
    handleCancelImageDownload,
    setUserChangedBackendFilter,
  };
}
