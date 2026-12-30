/**
 * The other ways a chat model runs on this phone: its LiteRT files (iPhone and Android) and its MLX folders
 * (iPhone), found on Hugging Face for any model by the shared lookup (@offgrid/models findModelVersions).
 */
import { useEffect, useState } from 'react';
import { NativeModules, Platform } from 'react-native';
import {
  bestEngine, findModelVersions, liteRtBaseKey, liteRtFileRunsHere, liteRtNpuSocOf, modelFamilyKey,
  timedFastest, type LiteRtPhone, type ModelVersion, type VersionFormat,
} from '@offgrid/models';
import { isLiteRTModel, type DownloadedModel, type ModelFile, type ModelInfo } from '../types';
import { useAppStore } from '../stores/appStore';
import logger from '../utils/logger';
import { fileExceedsBudget, textModelBudget } from './memoryBudget';
import { determineCredibility } from './modelManager/storage';
import { curatedLiteRTEntries, liteRTRecommendedModel, useCuratedLiteRTEntries, type CuratedLiteRTEntry } from './curatedLiteRTRegistry';
import { isLiteRTAvailable } from './engines';
import type { DevicePick } from './devicePicks';
import { hardwareService } from './hardware';

/** The LiteRT-LM both apps ship (android/app/build.gradle, ios/LiteRTLM). */
const LITERT_LM_VERSION = '0.21.0';

export interface ModelVersionChoice {
  format: VersionFormat;
  file: ModelFile;
  /** The model the download belongs to: the repo that holds this version. */
  model: ModelInfo;
  /** The size recommended for its engine. */
  leads: boolean;
}

/** Of these MLX model kinds (config.json's model_type), the ones this app's MLX runs. None off an iPhone. */
async function mlxTypesHere(types: string[]): Promise<Set<string>> {
  const supported: undefined | ((types: string[]) => Promise<string[]>) = NativeModules.LiteRTModule?.supportedMLXTypes;
  return new Set(supported && types.length > 0 ? await supported(types) : []);
}

function versionFile(version: ModelVersion): ModelFile {
  const quantization = version.format === 'mlx' ? ['MLX', version.quant] : ['LiteRT', version.quant];
  const file = {
    quantization: quantization.filter(Boolean).join(' '),
    size: version.sizeBytes,
    liteRTVision: version.readsImages,
    ...(version.contextTokens ? { contextTokens: version.contextTokens } : {}),
  };
  if (version.format === 'litert') {
    const [only] = version.files;
    return { ...file, name: version.name, downloadUrl: only.url, ...(only.sha256 ? { sha256: only.sha256 } : {}) };
  }
  // An MLX model is a folder. It downloads as a model of several parts does, its first weights file leading,
  // and each part's name carries the folder: every such folder has a config.json of its own.
  const folder = version.repoId.replace('/', '_');
  const parts = [...version.files]
    .sort((a, b) => Number(b.path.endsWith('.safetensors')) - Number(a.path.endsWith('.safetensors')) || a.path.localeCompare(b.path))
    .map(({ path, sizeBytes, url, sha256 }) => ({ name: `${folder}/${path}`, size: sizeBytes, downloadUrl: url, ...(sha256 ? { sha256 } : {}) }));
  const [first] = parts;
  return { ...file, name: first.name, downloadUrl: first.downloadUrl, ...(first.sha256 ? { sha256: first.sha256 } : {}), parts };
}

/** The engines beside llama.cpp that this phone runs. */
export function versionFormatsHere(): VersionFormat[] {
  return [...(isLiteRTAvailable() ? ['litert' as const] : []), ...(Platform.OS === 'ios' ? ['mlx' as const] : [])];
}

async function modelVersionChoices(
  model: Pick<ModelInfo, 'id' | 'name' | 'description'>,
  phone: { ramGB: number; liteRt: LiteRtPhone },
): Promise<ModelVersionChoice[]> {
  const ios = Platform.OS === 'ios';
  const formats = versionFormatsHere();
  if (formats.length === 0) return [];
  const versions = await findModelVersions(model.id, { formats, platform: ios ? 'ios' : 'android', liteRtRuntime: LITERT_LM_VERSION });
  const mlxTypes = await mlxTypesHere(versions.flatMap(version => (version.modelType ? [version.modelType] : [])));
  const usable = versions.filter(version =>
    !fileExceedsBudget(version.sizeBytes, phone.ramGB, textModelBudget(phone.ramGB))
    && (version.format === 'mlx' ? mlxTypes.has(version.modelType ?? '') : liteRtFileRunsHere(version.name, phone.liteRt)));
  // One of each format leads: the size its publisher names, with pictures where the model has them.
  const leads = formats.map(format => usable.filter(version => version.format === format)
    .sort((a, b) => Number(b.recommended) - Number(a.recommended) || Number(b.readsImages) - Number(a.readsImages) || a.sizeBytes - b.sizeBytes)[0]);
  return usable.map(version => ({
    format: version.format,
    file: versionFile(version),
    model: {
      id: version.repoId, name: model.name, author: version.org, description: model.description,
      downloads: version.downloads, likes: 0, tags: [], lastModified: '', files: [], credibility: determineCredibility(version.org),
    },
    leads: leads.includes(version),
  }));
}

/** Of our own LiteRT builds, the ones of this model. */
export const curatedLiteRTOf = (name: string, entries: readonly CuratedLiteRTEntry[]): CuratedLiteRTEntry[] => {
  const key = liteRtBaseKey(name.replace(/[ -](?:it|instruct)$/i, ''));
  return key ? entries.filter(entry => entry.offered !== false && liteRtBaseKey(entry.displayName) === key) : [];
};

/** The LiteRT builds we picked and timed ourselves, which stand in for the ones the lookup finds. This phone's NPU build leads. */
function curatedLiteRTChoices(model: Pick<ModelInfo, 'name'>, entries: readonly CuratedLiteRTEntry[], { ramGB, liteRt }: { ramGB: number; liteRt: LiteRtPhone }): ModelVersionChoice[] {
  if (!isLiteRTAvailable()) return [];
  const parent = liteRTRecommendedModel(entries);
  return curatedLiteRTOf(model.name, entries)
    .filter(entry => liteRtFileRunsHere(entry.fileName, liteRt) && !fileExceedsBudget(entry.sizeBytes, ramGB, textModelBudget(ramGB)))
    .sort((a, b) => Number(liteRtNpuSocOf(b.fileName) !== null) - Number(liteRtNpuSocOf(a.fileName) !== null))
    .flatMap((entry, index) => {
      const file = parent.files.find(candidate => candidate.name === entry.fileName);
      return file ? [{ format: 'litert' as const, file, model: { ...parent, name: entry.displayName }, leads: index === 0 }] : [];
    });
}

/** How long a pick waits for Hugging Face before its GGUF, which needs no lookup, is offered instead. */
const LOOKUP_MS = 6000;

/**
 * A pick as this phone should download it: for the engine its page opens on (shared bestEngine), so onboarding, the
 * picks and every "get this one" button hand out the same version. The GGUF when that is best, or the lookup can't answer.
 */
export async function asBestVersion(pick: DevicePick): Promise<DevicePick> {
  const ramGB = hardwareService.getTotalMemoryGB();
  const liteRt = await hardwareService.getLiteRtPhone();
  const ours = curatedLiteRTChoices(pick.model, curatedLiteRTEntries(), { ramGB, liteRt }).filter(choice => choice.leads);
  const device = hardwareService.timedPhone;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Only a model we timed on this phone can win from the lookup, so no other one waits for it.
  const found = timedFastest(pick.model.id, device)
    ? await Promise.race([
      modelVersionChoices(pick.model, { ramGB, liteRt }).catch(() => []),
      new Promise<ModelVersionChoice[]>(resolve => { timer = setTimeout(() => resolve([]), LOOKUP_MS); }),
    ]).finally(() => clearTimeout(timer))
    : [];
  const leads = [...ours, ...found.filter(choice => choice.leads && !ours.some(own => own.format === choice.format))];
  const engine = bestEngine(pick.model.id, device, [
    { engine: 'llama', readsPhotos: !!pick.file.mmProjFile },
    ...leads.map(choice => ({ engine: choice.format, readsPhotos: !!choice.file.liteRTVision, ours: ours.includes(choice) })),
  ]);
  const best = leads.find(choice => choice.format === engine);
  return best ? { ...pick, file: best.file, sizeBytes: best.file.size, repoId: best.model.id } : pick;
}

/** The same picks, each moving to its best version once that is known. */
export function useBestVersions(picks: readonly DevicePick[]): readonly DevicePick[] {
  const [best, setBest] = useState<{ of: readonly DevicePick[]; picks: readonly DevicePick[] }>({ of: [], picks: [] });
  useEffect(() => {
    let left = false;
    Promise.all(picks.map(asBestVersion))
      .then(found => { if (!left) setBest({ of: picks, picks: found }); })
      .catch(error => logger.warn('[ModelVersions] picks stay as they are', error));
    return () => { left = true; };
  }, [picks]);
  return best.of === picks ? best.picks : picks;
}

/** A version already on the phone, from its own record: listed at once, and with no connection. */
function versionOnPhone(record: DownloadedModel & { liteRTVision?: boolean }, model: ModelInfo): ModelVersionChoice {
  const repoId = record.id.slice(0, -(record.fileName.length + 1));
  return {
    format: record.engine === 'mlx' ? 'mlx' : 'litert',
    file: { name: record.fileName, size: record.fileSize, quantization: record.quantization, downloadUrl: '', liteRTVision: record.liteRTVision },
    model: { ...model, id: repoId, author: record.author, credibility: record.credibility },
    leads: false,
  };
}

/** Every version of the open model, ours first. `looking` until Hugging Face answers; its GGUF sizes never wait for it. */
export function useModelVersions(model: ModelInfo, ramGB: number, liteRt: LiteRtPhone): { versions: ModelVersionChoice[]; looking: boolean } {
  const curated = curatedLiteRTChoices(model, useCuratedLiteRTEntries(), { ramGB, liteRt });
  const downloadedModels = useAppStore(state => state.downloadedModels);
  const [found, setFound] = useState<{ id: string; choices: ModelVersionChoice[] }>({ id: '', choices: [] });
  const { id, name, description } = model;
  useEffect(() => {
    if (id.startsWith('offgrid/')) return undefined;
    let left = false;
    modelVersionChoices({ id, name, description }, { ramGB, liteRt })
      .then(choices => { if (!left) setFound({ id, choices }); })
      .catch(error => {
        logger.warn(`[ModelVersions] could not look up ${id}`, error);
        if (!left) setFound({ id, choices: [] });
      });
    return () => { left = true; };
  }, [id, name, description, ramGB, liteRt]);
  const choices = found.id === id ? found.choices : [];
  const listed = curated.length > 0 ? [...curated, ...choices.filter(choice => choice.format !== 'litert')] : choices;
  const onPhone = id.startsWith('offgrid/') ? [] : downloadedModels.filter(record => isLiteRTModel(record) && record.id.endsWith(`/${record.fileName}`)
    && modelFamilyKey(record.id.slice(0, -(record.fileName.length + 1))) === modelFamilyKey(id)
    && !listed.some(choice => choice.file.name === record.fileName));
  return { versions: [...listed, ...onPhone.map(record => versionOnPhone(record, model))], looking: found.id !== id && !id.startsWith('offgrid/') };
}
