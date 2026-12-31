import { videoSeam } from '../bootstrap/videoSeam';
import { ramFitScore } from '../utils/recommendedModels';
import { fileExceedsBudget } from './memoryBudget';
import { imageModelFitsPhone, isImageModelWorthPicking } from './imageModelMemory';
import { devicePicks, pickRepo, starterPick, type DevicePick, type PickSlot } from './devicePicks';
import { fetchModelFiles } from './modelCatalogFiles';
import { asBestVersion } from './modelVersions';
import { hardwareService } from './hardware';
import { WHISPER_MODELS } from './whisperModels';
import { completeVideoPacks, videoPacksForPhone } from './phoneVideoPacks';
import { withRemoteCatalog } from '../stores/modelCatalogStore';
import type { AutoSetupCompatibleCatalog } from './autoSetupPlan';
import { autoSetupImageCatalogProvider } from './autoSetupImageCatalogProvider';
import { BUNDLED_EMBEDDING_MODEL, RECOMMENDED_EMBEDDING_MODELS } from './huggingFaceModelBrowser';

const MB = 1024 * 1024;

export interface AutoSetupCatalogBoundaries {
  totalMemoryGB: () => number | Promise<number>;
  fetchTextFiles: typeof fetchModelFiles;
  imageRecommendation: typeof hardwareService.getImageModelRecommendation;
  imageModels: typeof autoSetupImageCatalogProvider.load;
}

const productionCatalogBoundaries: AutoSetupCatalogBoundaries = {
  totalMemoryGB: async () => {
    await hardwareService.getDeviceInfo();
    return hardwareService.getTotalMemoryGB();
  },
  fetchTextFiles: fetchModelFiles,
  imageRecommendation: () => hardwareService.getImageModelRecommendation(),
  imageModels: () => autoSetupImageCatalogProvider.load(),
};

/** Setup's chat models are this phone's Fast, Balanced and Best: the shared picking rule over the
 *  catalog pool (bundled plus catalog/models.json), the same three the Models screen offers, each in the
 *  version that is best on this phone. */
async function buildAutoSetupPickCandidates(ramGB: number): Promise<AutoSetupCompatibleCatalog['text']> {
  const starter = starterPick(ramGB);
  const picks: { slot: PickSlot | 'starter'; pick: DevicePick }[] = [
    ...(starter ? [{ slot: 'starter' as const, pick: starter }] : []),
    ...devicePicks(ramGB).map(pick => ({ slot: pick.slot, pick })),
  ];
  const best = await Promise.all(picks.map(async ({ slot, pick }) => ({ slot, pick: await asBestVersion(pick) })));
  return best.map(({ slot, pick }) => ({
    id: `${pickRepo(pick)}/${pick.file.name}`,
    name: pick.model.name,
    kind: 'text' as const,
    sizeBytes: pick.sizeBytes,
    fitScore: 0,
    parameterCountB: pick.model.paramCount,
    pick: slot,
    payload: { modelId: pickRepo(pick), file: pick.file },
  }));
}

/** Resolve the live catalogs, then admit candidates through the existing device-fit owners. */
export async function loadAutoSetupCompatibleCatalog(
  boundaries: AutoSetupCatalogBoundaries = productionCatalogBoundaries,
): Promise<AutoSetupCompatibleCatalog> {
  const ramGB = await boundaries.totalMemoryGB();
  const text = await buildAutoSetupPickCandidates(ramGB);

  const imageRecommendation = await boundaries.imageRecommendation();
  const imageModels = await boundaries.imageModels();
  // sd.cpp runs on every phone; the fast engine is still preferred below when it has a fit.
  const compatibleImages = imageModels.filter(model =>
    (model.backend === 'sd' || imageRecommendation.compatibleBackends.includes(model.backend)) &&
    (!imageRecommendation.qnnVariant || model.backend !== 'qnn' || model.variant === imageRecommendation.qnnVariant) &&
    !fileExceedsBudget(model.size, ramGB) && imageModelFitsPhone(model, ramGB) && isImageModelWorthPicking(model),
  );
  const recommendedBackendImages = compatibleImages.filter(
    model => model.backend === imageRecommendation.recommendedBackend,
  );
  const imageCandidates = recommendedBackendImages.length > 0 ? recommendedBackendImages : compatibleImages;
  const image = imageCandidates.map((model, index) => ({
    id: model.id,
    name: model.name,
    kind: 'image' as const,
    sizeBytes: model.size,
    fitScore: imageRecommendation.recommendedModels?.some(label =>
      [model.name, model.repo, model.id].some(value => value?.toLowerCase().includes(label)),
    ) ? 0 : index + 1,
    payload: model,
  }));

  const stt = withRemoteCatalog('transcription', WHISPER_MODELS).filter(model =>
    model.lang === 'multi' && !fileExceedsBudget(model.size * MB, ramGB),
  ).map(model => ({
    id: model.id,
    name: `${model.name} Speech`,
    kind: 'stt' as const,
    sizeBytes: model.size * MB,
    fitScore: model.id === 'large-v3-turbo'
      ? 0
      : Math.abs(model.size - Math.min(809, ramGB * 100)),
    payload: { modelId: model.id },
  }));

  // Video is Pro: without it Auto Setup offers no video model.
  const videoOn = videoSeam.available();
  const packs = videoOn ? completeVideoPacks() : [];
  const video = (videoOn ? videoPacksForPhone(ramGB) : []).map(model => {
    const sizeBytes = model.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
    return {
      id: model.id, name: model.name, kind: 'video' as const, sizeBytes,
      fitScore: ramFitScore(model.minRamGb!, ramGB), payload: model,
    };
  });
  const videoExclusionReason = video.length ? undefined
    : !videoOn ? 'Video needs Off Grid AI Pro.'
    : packs.length
      ? 'Videos are made on your computer with Off Grid AI Desktop.'
      : 'Auto Setup has no complete video model to download.';
  const embedding = [BUNDLED_EMBEDDING_MODEL, ...RECOMMENDED_EMBEDDING_MODELS]
    .map((model, index) => ({
      id: model.id,
      name: model.name,
      kind: 'embedding' as const,
      sizeBytes: model.size,
      fitScore: index === 1 ? 0 : index,
      payload: model,
    }));
  // Too little memory for any pack here: the phone makes videos on a paired computer instead.
  const videoOnComputer = !video.length && packs.length > 0;
  return { text, image, stt, video, videoExclusionReason, videoOnComputer, embedding };
}
