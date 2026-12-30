import { CATALOG, readableModelName } from '@offgrid/models';
import type { DownloadedModel, GeneratedVideo, GenerationMeta } from '../types';

export const getMmProjFileSize = (m?: DownloadedModel): number =>
  m?.engine === 'llama' ? (m.mmProjFileSize ?? 0) : 0;

/**
 * The ONE test for "is this a LiteRT model file".
 *
 * Five call sites each spelled the extension out — the import guard, the import display name, the
 * registry row builder, the multi-file picker and the acceleration check. A format is one fact
 * about a file, so it gets one answer; adding a second LiteRT extension used to mean finding all
 * five.
 */
export const isLiteRTFileName = (fileName: string): boolean =>
  fileName.toLowerCase().endsWith('.litertlm');

/** An MLX model goes by the first weights file in its folder ("lmstudio-community_Qwen3.5-0.8B-MLX-4bit/model.safetensors"). */
export const isMLXFileName = (fileName: string): boolean => fileName.endsWith('.safetensors');

/**
 * A chat model's name for a person, from the shared owner of names: never its file. The Hugging Face repo names it when
 * its id has one; an imported or recovered model has only its file to go by.
 */
export function chatModelName(model: { id: string; fileName?: string; name?: string }): string {
  // Records from older versions can lack a file name.
  const fileName = model.fileName ?? '';
  const repo = /^[\w.-]+\/[\w.-]+(?=\/|$)/.exec(model.id)?.[0];
  const file = isMLXFileName(fileName) ? fileName.replace(/^[^_/]*_/, '').replace(/\/[^/]*$/, '') : fileName;
  return readableModelName(model.name, repo ?? file.replace(/\.(?:pte|task|zip|tar)$/i, ''), isMLXFileName(fileName) ? undefined : fileName);
}

/** Use the catalog label without changing the repository ID or file names. */
export const videoModelDisplayName = (id: string, fallback: string = id): string =>
  CATALOG.find(model => model.kind === 'video' && model.id === id)?.name ?? fallback;

/** Generation facts shared by new messages and older saved video attachments. */
export const videoGenerationMeta = (video: GeneratedVideo): GenerationMeta => ({
  modelName: videoModelDisplayName(video.modelId),
  resolution: `${video.width} × ${video.height}`,
  steps: video.steps,
  guidanceScale: video.guidance,
  frames: video.frames,
  fps: video.fps,
  seed: video.seed,
});
