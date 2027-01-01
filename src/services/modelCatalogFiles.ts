import { Platform } from 'react-native';
import { collapseSplitGgufParts, extractQuantization, type ModelEntry } from '@offgrid/models';
import { prefersQ4_0 } from '@ogai/react-native';
import type { ModelFile } from '../types';
import { useAppStore } from '../stores/appStore';
import { huggingFaceService, splitPartOf } from './huggingface';
import logger from '../utils/logger';

/** The quants a curated download takes, best first. Android on the CPU or the NPU takes Q4_0 when
 *  the model offers it (llama.cpp repacks it for ARM; HTP runs it natively), else Q4_K_M. */
export function preferredDownloadQuants(): string[] {
  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  const backend = useAppStore.getState().settings.inferenceBackend;
  return prefersQ4_0(platform, backend) ? ['Q4_0', 'Q4_K_M'] : ['Q4_K_M'];
}

/** Resolve each curated model's preferred file from the catalog boundary. */
export async function fetchModelFiles(models: { id: string }[]): Promise<Record<string, ModelFile[]>> {
  const filesMap: Record<string, ModelFile[]> = {};
  const preferred = preferredDownloadQuants();
  await Promise.all(models.map(async model => {
    try {
      const files = await huggingFaceService.getModelFiles(model.id);
      const file = preferred
        .map(quant => files.find(candidate => candidate.quantization.toUpperCase() === quant))
        .find(Boolean);
      if (file) filesMap[model.id] = [file];
    } catch (error) {
      logger.error(`Error fetching files for ${model.id}:`, error);
    }
  }));
  return filesMap;
}

/**
 * A catalog model's sizes, read from the catalog itself: each primary file, with the model's vision
 * file beside it. The model page falls back to these when Hugging Face cannot list the repo (offline,
 * a network that blocks it, a rate limit), so a catalog model can still be picked and downloaded.
 */
export function catalogModelFiles(modelId: string, catalog: readonly ModelEntry[]): ModelFile[] {
  const entry = catalog.find(candidate => candidate.id === modelId);
  const files = entry?.files ?? [];
  const mmproj = files.find(file => file.role === 'mmproj');
  // A split model's parts are joined into one choice, as the Hugging Face listing does: picked alone, a
  // part would download one part.
  return collapseSplitGgufParts(files
    .filter(file => (file.role ?? 'primary') === 'primary')
    .map(file => ({
      name: file.name,
      size: file.sizeBytes ?? 0,
      quantization: extractQuantization(file.name),
      downloadUrl: file.url,
      ...(file.sha256 ? { sha256: file.sha256 } : {}),
      ...(mmproj ? { mmProjFile: { name: mmproj.name, size: mmproj.sizeBytes ?? 0, downloadUrl: mmproj.url, ...(mmproj.sha256 ? { sha256: mmproj.sha256 } : {}) } } : {}),
    })))
    .map(({ parts, ...file }) => (parts ? { ...file, parts: parts.map(splitPartOf) } : file));
}
