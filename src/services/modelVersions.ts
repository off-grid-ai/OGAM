/**
 * The other ways a chat model runs on this phone: its LiteRT files (iPhone and Android) and its MLX folders
 * (iPhone), found on Hugging Face for any model by the shared lookup (@offgrid/models findModelVersions).
 */
import { useEffect, useState } from 'react';
import { NativeModules, Platform } from 'react-native';
import {
  findModelVersions, liteRtBaseKey, liteRtFileRunsHere,
  type LiteRtPhone, type ModelVersion, type VersionFormat,
} from '@offgrid/models';
import type { ModelFile, ModelInfo } from '../types';
import logger from '../utils/logger';
import { fileExceedsBudget, textModelBudget } from './memoryBudget';
import { determineCredibility } from './modelManager/storage';
import { LITERT_PARENT_ID, useCuratedLiteRTEntries } from './curatedLiteRTRegistry';
import { liteRTRecommendedModel } from '../screens/ModelsScreen/litertRecommended';
import { isLiteRTAvailable } from './engines';

/** The LiteRT-LM both apps ship (android/app/build.gradle, ios/LiteRTLM). */
const LITERT_LM_VERSION = '0.21.0';

export interface ModelVersionChoice {
  format: VersionFormat;
  file: ModelFile;
  /** The model the download belongs to: the repo that holds this version. */
  model: ModelInfo;
  /** Listed with the sizes. The others wait under "All files". */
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

export async function modelVersionChoices(
  model: Pick<ModelInfo, 'id' | 'description'>,
  phone: { ramGB: number; liteRt: LiteRtPhone },
): Promise<ModelVersionChoice[]> {
  const ios = Platform.OS === 'ios';
  const formats: VersionFormat[] = [...(isLiteRTAvailable() ? ['litert' as const] : []), ...(ios ? ['mlx' as const] : [])];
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
      id: version.repoId, name: version.name.replace(/\.litertlm$/i, ''), author: version.org, description: model.description,
      downloads: version.downloads, likes: 0, tags: [], lastModified: '', files: [], credibility: determineCredibility(version.org),
    },
    leads: leads.includes(version),
  }));
}

/** The LiteRT build we picked and timed ourselves, which stands in for the ones the lookup finds. */
function useCuratedLiteRT(model: ModelInfo, ramGB: number, liteRt: LiteRtPhone): ModelVersionChoice | null {
  const entries = useCuratedLiteRTEntries();
  if (model.id === LITERT_PARENT_ID || !isLiteRTAvailable()) return null;
  const parent = liteRTRecommendedModel(entries);
  const entry = entries.find(candidate => liteRtBaseKey(candidate.displayName) === liteRtBaseKey(model.name)
    && liteRtFileRunsHere(candidate.fileName, liteRt) && !fileExceedsBudget(candidate.sizeBytes, ramGB, textModelBudget(ramGB)));
  const file = entry && parent.files.find(candidate => candidate.name === entry.fileName);
  return file ? { format: 'litert', file, model: { ...parent, name: entry.displayName }, leads: true } : null;
}

/** Every version of the open model, ours first. Empty until Hugging Face answers; its GGUF sizes never wait for it. */
export function useModelVersions(model: ModelInfo, ramGB: number, liteRt: LiteRtPhone): ModelVersionChoice[] {
  const curated = useCuratedLiteRT(model, ramGB, liteRt);
  const [found, setFound] = useState<{ id: string; choices: ModelVersionChoice[] }>({ id: '', choices: [] });
  const { id, description } = model;
  useEffect(() => {
    if (id.startsWith('offgrid/')) return undefined;
    let left = false;
    modelVersionChoices({ id, description }, { ramGB, liteRt })
      .then(choices => { if (!left) setFound({ id, choices }); })
      .catch(error => logger.warn(`[ModelVersions] could not look up ${id}`, error));
    return () => { left = true; };
  }, [id, description, ramGB, liteRt]);
  const choices = found.id === id ? found.choices : [];
  return curated ? [curated, ...choices.filter(choice => choice.format !== 'litert')] : choices;
}
