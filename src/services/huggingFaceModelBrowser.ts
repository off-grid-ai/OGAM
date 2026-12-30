import { Buffer } from 'buffer';
import { Platform } from 'react-native';
import {
  CATALOG,
  searchHuggingFace,
  resolveHuggingFaceModel,
  type MobileWhisperCatalogModel,
  extractQuantization,
  cleanModelName,
  imageEngineSettings,
  isCompleteSDCheckpointHeader,
  isImageWeightAvailableOn,
  isSDImageWeight,
  QWEN_IMAGE_21_WEIGHT,
  SD_CHECKPOINT_HEADER_BYTES,
  sdImagePackFor,
} from '@offgrid/models';
import RNFS from 'react-native-fs';
import { imageModelFitsPhone } from './imageModelMemory';
import type { ImageModelDescriptor } from './imageModelDownloadTypes';
import { useModelCatalogStore, withRemoteCatalog } from '../stores/modelCatalogStore';

export interface HFImageModel {
  id: string;
  name: string;
  displayName: string;
  backend: ImageModelDescriptor['backend'];
  huggingFaceFiles?: ImageModelDescriptor['huggingFaceFiles'];
  variant?: string;
  downloadUrl: string;
  fileName: string;
  size: number;
  repo: string;
  /** sd.cpp catalog models: the memory the shared catalog says the model needs. */
  minRamGb?: number;
  /** A newer catalog model replaces it: an install keeps working, but it is not offered. */
  supersededBy?: string;
  /** The public text-to-image vote (ModelEntry.publicScore), where the board tests the model. */
  publicScore?: number;
}

interface HFTreeEntry {
  type: string;
  path: string;
  size: number;
  lfs?: { oid: string; size: number; pointerSize: number };
}

const REPOS = {
  mnn: 'xororz/sd-mnn',
  qnn: 'xororz/sd-qnn',
} as const;

const VARIANT_LABELS: Record<string, string> = {
  min: 'For non-flagship Snapdragon chips',
  '8gen1': 'For Snapdragon 8 Gen 1',
  '8gen2': 'For Snapdragon 8 Gen 2/3/4/5',
};

let cachedModels: HFImageModel[] | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function insertSpaces(name: string): string {
  // Insert space before uppercase letters that follow lowercase or digits
  // e.g. "AnythingV5" -> "Anything V5", "AbsoluteReality" -> "Absolute Reality"
  return name.replaceAll(/([a-z\d])([A-Z])/g, '$1 $2');
}

function parseFileName(fileName: string, backend: 'mnn' | 'qnn'): Omit<HFImageModel, 'downloadUrl' | 'size' | 'repo'> | null {
  if (!fileName.endsWith('.zip')) return null;

  const baseName = fileName.replace('.zip', '');

  if (backend === 'qnn') {
    // NPU: e.g. "AnythingV5_qnn2.28_8gen2.zip"
    const match = baseName.match(/^(.+?)_qnn[\d.]+_(.+)$/);
    if (!match) return null;
    const [, name, variant] = match;
    const displayVariant = variant === 'min' ? 'non-flagship' : variant;
    return {
      id: `${name.toLowerCase()}_npu_${variant}`,
      name,
      displayName: `${insertSpaces(name)} (NPU ${displayVariant})`,
      backend: 'qnn',
      variant,
      fileName,
    };
  }

  // GPU: e.g. "AnythingV5.zip"
  return {
    id: `${baseName.toLowerCase()}_cpu`,
    name: baseName,
    displayName: `${insertSpaces(baseName)} (GPU)`,
    backend: 'mnn',
    fileName,
  };
}

async function fetchRepoFiles(repo: string): Promise<HFTreeEntry[]> {
  const response = await fetch(`https://huggingface.co/api/models/${repo}/tree/main`);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${repo}: HTTP ${response.status}`);
  }
  return response.json();
}

export async function fetchAvailableModels(forceRefresh = false, opts?: { skipQnn?: boolean }): Promise<HFImageModel[]> {
  if (!forceRefresh && cachedModels && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cachedModels;
  }

  const fetchQnn = !opts?.skipQnn;
  const [mnnFiles, qnnFiles] = await Promise.all([
    fetchRepoFiles(REPOS.mnn),
    fetchQnn ? fetchRepoFiles(REPOS.qnn) : Promise.resolve([] as HFTreeEntry[]),
  ]);

  const models: HFImageModel[] = [];

  for (const entry of mnnFiles) {
    if (entry.type !== 'file') continue;
    const parsed = parseFileName(entry.path, 'mnn');
    if (!parsed) continue;
    models.push({
      ...parsed,
      downloadUrl: `https://huggingface.co/${REPOS.mnn}/resolve/main/${entry.path}`,
      size: entry.lfs?.size ?? entry.size,
      repo: REPOS.mnn,
    });
  }

  for (const entry of qnnFiles) {
    if (entry.type !== 'file') continue;
    const parsed = parseFileName(entry.path, 'qnn');
    if (!parsed) continue;
    models.push({
      ...parsed,
      downloadUrl: `https://huggingface.co/${REPOS.qnn}/resolve/main/${entry.path}`,
      size: entry.lfs?.size ?? entry.size,
      repo: REPOS.qnn,
    });
  }

  // Sort: GPU first, then NPU; alphabetically within each group
  models.sort((a, b) => {
    if (a.backend !== b.backend) return a.backend === 'mnn' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  cachedModels = models;
  cacheTimestamp = Date.now();
  return models;
}

export function getVariantLabel(variant?: string): string | undefined {
  return variant ? VARIANT_LABELS[variant] : undefined;
}

/** The look a model's name points to, or '' when the name says nothing. Unknown names used to be
 *  called 'anime', so RealVisXL, a photo model, was labelled anime (hand test 91). */
export function guessStyle(name: string): string {
  const lower = name.toLowerCase();
  if (
    lower.includes('real') ||
    lower.includes('chillout') ||
    lower.includes('photo')
  ) {
    return 'photorealistic';
  }
  if (['anime', 'anything', 'cartoon', 'meina', 'counterfeit'].some(word => lower.includes(word))) return 'anime';
  return '';
}

const QWEN_IMAGE_WEIGHT = QWEN_IMAGE_21_WEIGHT;

/** The sd.cpp image models this phone's runtime loads: complete checkpoints and the diffusion-transformer
 * packs (FLUX.2 klein, Z-Image, Qwen-Image 2.1) whose companion files the shared pack rules name.
 * Replaced models stay in this list so an install keeps its name and files; see getOfferedSDImageModels. */
export function getSDImageModels(): HFImageModel[] {
  // The bundled sd.cpp packs, plus every single-file image model the phone's catalog file
  // (OGAM catalog/models.json) lists: a new image model ships without an app update.
  const listed = new Set((useModelCatalogStore.getState().remote.models ?? [])
    .filter(model => model.kind === 'image').map(model => model.id));
  return withRemoteCatalog('models', CATALOG).filter(model => {
    const weight = model.files?.[0]?.name;
    if (model.kind !== 'image' || !weight || !isImageWeightAvailableOn(weight, Platform.OS)) return false;
    const pack = sdImagePackFor(weight);
    // Qwen-Image's Off Grid AI builds need 24 GB or more: phones list leejet's pack only.
    if (pack) return pack.family !== 'qwen-image-2.1' || model.id === 'leejet/Qwen-Image-2.1-GGUF';
    return model.files.length === 1 &&
      (listed.has(model.id) || /^(off-?grid-ai\/|mzwing\/SDXL-Lightning|OlegSkutte\/sdxl-turbo)/i.test(model.id));
  })
    .map(model => ({
      id: `sd-${model.id.replaceAll('/', '--')}`,
      name: model.name, displayName: model.name, backend: 'sd' as const,
      // Quant variants can have a distinct catalog ID in the same HF repository.
      repo: model.files[0].url.match(/^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\//i)?.[1] ?? model.id,
      fileName: model.files[0].name, downloadUrl: model.files[0].url,
      size: model.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0),
      huggingFaceFiles: model.files.map(file => ({ path: file.name, size: file.sizeBytes ?? 0, downloadUrl: file.url, sha256: file.sha256 })),
      minRamGb: model.minRamGb,
      supersededBy: model.supersededBy,
      publicScore: model.publicScore,
    }));
}

/** The sd.cpp image models offered for download: every runnable one a newer model does not replace. */
export function getOfferedSDImageModels(): HFImageModel[] {
  return getSDImageModels().filter(model => !model.supersededBy);
}

/**
 * The sd.cpp catalog models this phone can run: those whose catalog memory need fits its RAM.
 * The one list the Image tab's recommendations and Auto Setup both read.
 */
export function getRecommendedSDImageModels(ramGB: number): HFImageModel[] {
  return getOfferedSDImageModels().filter(model =>
    (!model.minRamGb || model.minRamGb <= ramGB) && imageModelFitsPhone(model, ramGB));
}

/** Filename candidates only. New checkpoint candidates must pass tensor validation. */
export { isSDImageWeight };

export async function validateSDCheckpointFile(path: string): Promise<boolean> {
  const size = Number((await RNFS.stat(path)).size);
  return isCompleteSDCheckpointHeader(Buffer.from(await RNFS.read(path, Math.min(size, SD_CHECKPOINT_HEADER_BYTES), 0, 'base64'), 'base64'));
}

/** The same required-file list is used by loading, recovery, and model transfer. */
export function getSDImagePackFiles(names: string[], modelId?: string): NonNullable<HFImageModel['huggingFaceFiles']> | null {
  const weights = names.filter(isSDImageWeight);
  if (weights.length !== 1) return null;
  const templates = getSDImageModels();
  const pack = sdImagePackFor(weights[0]);
  if (!pack) {
    const template = templates.find(model => model.id === modelId && model.fileName === weights[0]);
    return [{ path: weights[0], size: 0, sha256: template?.huggingFaceFiles?.[0].sha256 }];
  }
  // The pack's own catalog entry, else one of its family (a Qwen-Image pack found by search uses leejet's companions).
  const family = templates.filter(model => sdImagePackFor(model.fileName)?.family === pack.family);
  const template = family.find(model => model.id === modelId) ?? family.find(model => model.fileName === weights[0]) ??
    family.find(model => model.repo === 'leejet/Qwen-Image-2.1-GGUF');
  if (!template?.huggingFaceFiles) return null;
  return template.huggingFaceFiles.map(file => file.path === template.fileName
    ? { path: weights[0], size: 0, sha256: modelId === template.id && weights[0] === file.path ? file.sha256 : undefined }
    : file);
}

/** Replace catalog size estimates with immutable Hugging Face file metadata. */
export async function resolveSDImageDownloadFiles(repo: string, files: NonNullable<HFImageModel['huggingFaceFiles']>) {
  if (files.every(file => file.sha256 && /\/resolve\/[a-f0-9]{40}\//i.test(file.downloadUrl ?? ''))) return files;
  const response = await fetch(`https://huggingface.co/api/models/${repo}?blobs=true`);
  if (!response.ok) throw new Error('Could not verify the image download files. Try again.');
  const data = await response.json() as { sha: string; siblings?: { rfilename: string; size?: number; lfs?: { size: number; sha256?: string } }[] };
  if (!/^[a-f0-9]{40}$/i.test(data.sha)) throw new Error('The model repository has no stable revision.');
  return files.map(file => {
    if (file.sha256 && /\/resolve\/[a-f0-9]{40}\//i.test(file.downloadUrl ?? '')) return file;
    const source = data.siblings?.find(candidate => candidate.rfilename === file.path);
    const size = source?.lfs?.size ?? source?.size ?? 0;
    if (!source || size <= 0) throw new Error(`Required image file is missing: ${file.path}`);
    return { path: file.path, size, sha256: source.lfs?.sha256,
      downloadUrl: `https://huggingface.co/${repo}/resolve/${data.sha}/${file.path.split('/').map(encodeURIComponent).join('/')}` };
  });
}

export async function searchSDImageModels(query: string, signal?: AbortSignal): Promise<HFImageModel[]> {
  const params = new URLSearchParams({ search: query, pipeline_tag: 'text-to-image', sort: 'downloads', direction: '-1', limit: '10' });
  const [ggufRepos, checkpointResponse] = await Promise.all([
    searchHuggingFace(query, { kind: 'image', limit: 10, fetchImpl: (url, init) => fetch(url, { ...init, signal }) }),
    fetch(`https://huggingface.co/api/models?${params}`, { signal }),
  ]);
  if (!checkpointResponse.ok) throw new Error('Could not search image models on Hugging Face. Try again.');
  const checkpointRepos = await checkpointResponse.json() as { id: string }[];
  const repositories = [...new Map([...ggufRepos, ...checkpointRepos].map(repo => [repo.id, repo])).values()];
  const catalogModels = getSDImageModels();
  const template = catalogModels.find(model => model.repo === 'leejet/Qwen-Image-2.1-GGUF')!;
  const companion = template.huggingFaceFiles!.filter(file => file.path !== template.fileName);
  let readableRepos = 0;
  // A repo or file Hugging Face did not answer for (busy, or the connection dropped) is unknown, not a non-match.
  let unanswered = 0;
  const isUnanswered = (status: number): boolean => status === 429 || status >= 500;
  // Side by side: one after another took longer than the search may last. A search stopped at its time limit
  // keeps what was read by then.
  const found = await Promise.all(repositories.map(async repo => {
    const models: HFImageModel[] = [];
    try {
      const response = await fetch(`https://huggingface.co/api/models/${repo.id}?blobs=true`, { signal });
      if (!response.ok) {
        if (isUnanswered(response.status)) unanswered++;
        return models;
      }
      const data = await response.json() as { sha: string; siblings?: { rfilename: string; size?: number; lfs?: { size: number; sha256?: string } }[] };
      if (!/^[a-f0-9]{40}$/i.test(data.sha)) return models;
      readableRepos++;
      // Bound header work per repo. Unsupported files remain absent from downloads.
      // Root-level weights only: a pack is read from the top of its folder, so a nested checkpoint
      // would download in full and then not be found.
      const candidates = (data.siblings ?? []).filter(file => !file.rfilename.includes('/') && isSDImageWeight(file.rfilename) && (file.lfs?.size ?? file.size ?? 0) > 0).slice(0, 8);
      for (const file of candidates) {
        const downloadUrl = `https://huggingface.co/${repo.id}/resolve/${data.sha}/${file.rfilename.split('/').map(encodeURIComponent).join('/')}`;
        const qwen = QWEN_IMAGE_WEIGHT.test(file.rfilename);
        if (!qwen) {
          const header = await fetch(downloadUrl, { signal, headers: { Range: `bytes=0-${SD_CHECKPOINT_HEADER_BYTES - 1}` } });
          if (isUnanswered(header.status)) unanswered++;
          if (header.status !== 206 || !/^bytes 0-\d+\//.test(header.headers.get('content-range') ?? '') ||
            Number(header.headers.get('content-length')) > SD_CHECKPOINT_HEADER_BYTES) continue;
          if (!isCompleteSDCheckpointHeader(Buffer.from(await header.arrayBuffer()))) continue;
        }
        const size = file.lfs?.size ?? file.size ?? 0;
        const canonical = catalogModels.find(model => model.repo === repo.id && model.fileName === file.rfilename);
        const id = canonical?.id ?? `sd-${repo.id.replaceAll('/', '--')}--${file.rfilename}`;
        if (id.length > 160) continue;
        const displayName = canonical?.displayName ?? (qwen ? `Qwen Image 2.1 ${extractQuantization(file.rfilename)}` : file.rfilename.replace(/\.(gguf|safetensors)$/i, ''));
        const parts = [{ path: file.rfilename, size, downloadUrl, sha256: file.lfs?.sha256 }, ...(qwen ? companion : [])];
        models.push({ id, name: displayName, displayName, backend: 'sd', repo: repo.id, fileName: file.rfilename,
          downloadUrl, size: parts.reduce((sum, part) => sum + part.size, 0), huggingFaceFiles: parts });
      }
    } catch { unanswered++; /* One inaccessible repository must not hide other supported results. */ }
    return models;
  }));
  if (repositories.length && !readableRepos) throw new Error('Could not read image model files from Hugging Face. Try again.');
  const models = found.flat();
  if (!models.length && unanswered) throw new Error('Could not read image model files from Hugging Face. Try again.');
  // No supported checkpoint (Flux ships split files) is an empty result, not an error.
  return models;
}

export async function resolveSDImagePack(_modelId: string, modelPath: string) {
  const files = getSDImagePackFiles((await RNFS.readDir(modelPath)).filter(file => file.isFile()).map(file => file.name));
  if (!files) throw new Error('Select one complete SD checkpoint or a complete image model pack.');
  const weight = files[0].path;
  const defaults = imageEngineSettings(weight);
  const pack = sdImagePackFor(weight);
  if (!pack) {
    if (!await validateSDCheckpointFile(`${modelPath}/${weight}`)) throw new Error('This checkpoint is unsupported or incomplete. It must include the SD image model, text encoder, and VAE.');
    return { family: 'checkpoint', weight: `${modelPath}/${weight}`, vae: '', llm: '', sampler: defaults.sampler, scheduler: defaults.scheduler };
  }
  const required = (pattern: RegExp) => {
    const file = files.find(part => pattern.test(part.path));
    if (!file) throw new Error('The image model pack is incomplete.');
    return `${modelPath}/${file.path}`;
  };
  return { family: pack.family, weight: `${modelPath}/${weight}`,
    vae: required(pack.vae), llm: required(pack.llm),
    sampler: defaults.sampler, scheduler: defaults.scheduler };
}

/**
 * Speech-to-text models from Hugging Face that the Whisper engine can run: speech-recognition repos (the
 * shared search scopes by task) whose files include a whisper GGML weight (ggml-*.bin, resolved by
 * the shared resolver). Anything else is left out.
 */
export async function searchWhisperModels(query: string): Promise<MobileWhisperCatalogModel[]> {
  const repos = await searchHuggingFace(query, { kind: 'transcription', limit: 12 });
  const resolved = await Promise.allSettled(
    repos.map(repo => resolveHuggingFaceModel(repo.id, { kind: 'transcription' })),
  );
  return resolved.flatMap(result => {
    const model = result.status === 'fulfilled' ? result.value : null;
    const file = model?.kind === 'transcription' ? model.files[0] : undefined;
    if (!model || !file?.sizeBytes || !/\.bin$/i.test(file.name)) return [];
    if (!/whisper/i.test(model.id) && !/ggml-(?:tiny|base|small|medium|large)/i.test(file.name)) return [];
    const stem = file.name.replace(/^ggml-/i, '').replace(/\.bin$/i, '');
    return [{
      id: `hf-${model.id}-${stem}`.replace(/[^\w.-]+/g, '-'),
      name: `${model.name} ${stem}`,
      size: Math.ceil(file.sizeBytes / 1e6),
      lang: /(?:^|[._-])en(?:[._-]|$)/i.test(stem) ? 'en' : 'multi',
      url: file.url,
      description: `From ${model.id}`,
    }];
  });
}

export const BUNDLED_EMBEDDING_MODEL = {
  id: 'bundled:all-MiniLM-L6-v2-Q8_0', name: 'MiniLM L6 (built-in)',
  description: 'English text search. Included with the app.', size: 0, downloadUrl: undefined,
} as const;

/**
 * The built-in search model, prepared for Qualcomm's Hexagon NPU: about twice as fast on a document
 * (26-30 ms against 60-66 ms a passage, in the app, OnePlus Nord 5). Offered by searchModelsForPhone.
 */
export const NPU_SEARCH_MODEL = {
  id: 'off-grid-ai/all-MiniLM-L6-v2-Hexagon@v1/all-MiniLM-L6-v2-hexagon-v73.onnx',
  name: 'MiniLM L6 for the AI chip', description: 'English text search. Reads your documents faster.', size: 35370205,
  downloadUrl: 'https://huggingface.co/off-grid-ai/all-MiniLM-L6-v2-Hexagon/resolve/v1/all-MiniLM-L6-v2-hexagon-v73.onnx',
  sha256: '85f1a3442e629333aa9f340a819a2df2f2904165ee16f743142dda3f9faf2ede',
} as const;

/** Pinned Hugging Face files; runtime validation is still required on each phone. */
// In order of the public MTEB retrieval score: BGE Small 51.7, MiniLM L12 42.7 (the built-in L6 has 42.0).
// The multilingual one is for documents in other languages, which that English test doesn't cover.
export const RECOMMENDED_EMBEDDING_MODELS = [
  {
    id: 'CompendiumLabs/bge-small-en-v1.5-gguf@d32f8c040ea3b516330eeb75b72bcc2d3a780ab7/bge-small-en-v1.5-q8_0.gguf',
    name: 'BGE Small', description: 'English text search. Finds the right passage more often.', size: 36806944,
    downloadUrl: 'https://huggingface.co/CompendiumLabs/bge-small-en-v1.5-gguf/resolve/d32f8c040ea3b516330eeb75b72bcc2d3a780ab7/bge-small-en-v1.5-q8_0.gguf',
    sha256: 'ec38e8da142596baa913124ae50550de284b6916bf59577ef2f0cb9660c2f514',
  },
  {
    id: 'leliuga/all-MiniLM-L12-v2-GGUF@f048c4f3577816f9825989a59a7eed3c9afa3f1d/all-MiniLM-L12-v2.Q8_0.gguf',
    name: 'MiniLM L12', description: 'English text search, 12-layer encoder.', size: 36413728,
    downloadUrl: 'https://huggingface.co/leliuga/all-MiniLM-L12-v2-GGUF/resolve/f048c4f3577816f9825989a59a7eed3c9afa3f1d/all-MiniLM-L12-v2.Q8_0.gguf',
    sha256: '161d07a32057e754e1fe82e30547c736032ab255a6719890b7e76414c565b748',
  },
  {
    // The armand01 conversion this replaced carried a WordPiece vocabulary of 250,002 tokens over a
    // 250,037-row embedding table, so llama.cpp refused it ("token_embd.weight has wrong shape").
    id: 'mykor/paraphrase-multilingual-MiniLM-L12-v2.gguf@a964c09982b6e28b13646d5f9860b8a04f4182c4/paraphrase-multilingual-MiniLM-L12-118M-v2-Q6_K.gguf',
    name: 'Multilingual MiniLM L12', description: 'Text search across multiple languages.', size: 130724128,
    downloadUrl: 'https://huggingface.co/mykor/paraphrase-multilingual-MiniLM-L12-v2.gguf/resolve/a964c09982b6e28b13646d5f9860b8a04f4182c4/paraphrase-multilingual-MiniLM-L12-118M-v2-Q6_K.gguf',
    sha256: '83199ec9f234f797cadce91b2f96a492610ab0a274c808dc3c67a87ef65a01be',
  },
] as const;

/** GGUF text encoders are candidates until the local runtime validates the file. */
export async function searchEmbeddingModels(query: string, signal?: AbortSignal) {
  const params = new URLSearchParams({
    search: query.trim(), filter: 'gguf',
    sort: 'downloads', direction: '-1', limit: '20',
  });
  const searches = await Promise.all(['sentence-similarity', 'feature-extraction'].map(async tag => {
    const response = await fetch(`https://huggingface.co/api/models?${params}&pipeline_tag=${tag}`, { signal });
    if (!response.ok) throw new Error(`Embedding search failed: HTTP ${response.status}`);
    return await response.json() as { id: string }[];
  }));
  const repos = [...new Map(searches.flat().map(repo => [repo.id, repo])).values()];
  const listings = await Promise.allSettled(repos.map(async repo => {
    const result = await fetch(`https://huggingface.co/api/models/${repo.id}?blobs=true`, { signal });
    if (!result.ok) throw new Error(`Could not read ${repo.id}`);
    const data = await result.json() as {
      sha: string;
      gguf?: { architecture?: string };
      siblings?: { rfilename: string; size?: number; lfs?: { size: number; sha256?: string } }[];
    };
    if (!/^[a-f0-9]{40}$/i.test(data.sha) || (data.gguf?.architecture && data.gguf.architecture !== 'bert')) return [];
    return (data.siblings ?? []).filter(file =>
      /\.gguf$/i.test(file.rfilename) &&
      !/mmproj|(?:-\d{5}-of-\d{5})/i.test(file.rfilename) &&
      (file.lfs?.size ?? file.size ?? 0) > 0,
    ).map(file => ({
      id: `${repo.id}@${data.sha}/${file.rfilename}`,
      // The name a person reads ("Bge small en v1.5"), not "org/repo / file.gguf": the quant shows on
      // its own beside it (Mac, 2026-11-08).
      name: cleanModelName(file.rfilename),
      size: file.lfs?.size ?? file.size ?? 0,
      sha256: file.lfs?.sha256,
      downloadUrl: `https://huggingface.co/${repo.id}/resolve/${data.sha}/${file.rfilename.split('/').map(encodeURIComponent).join('/')}`,
    }));
  }));
  if (signal?.aborted) throw new Error('Embedding search cancelled');
  if (listings.length && listings.every(result => result.status === 'rejected')) {
    throw new Error('Could not read embedding model files. Try again.');
  }
  return listings.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}
