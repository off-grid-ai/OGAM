import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import {
  freePictureMemory, load, loadedModel, pictureGpuReady, pictureModelIn, preparePictureGpuAgain, run,
  type EngineRanOn, type ImageResult, type Placement,
} from '@ogai/react-native';
import { ImageGenerationParams, ImageGenerationProgress, GeneratedImage } from '../types';
import { useAppStore } from '../stores';
import { resolveSDImagePack } from './huggingFaceModelBrowser';
import { validateImageModelDir } from './imageModelIntegrity';
import logger from '../utils/logger';
import { withClothing, withSafetyNegative } from './contentSafety/promptFilter';
import { resolveOwnedDocumentPath } from '../utils/resolveDocumentPath';

type ProgressCallback = (progress: ImageGenerationProgress) => void;
type PreviewCallback = (preview: { previewPath: string; step: number; totalSteps: number }) => void;

/** A picture as the app keeps it, with where OGAI-E says it ran. */
export type DrawnImage = GeneratedImage & { ranOn?: EngineRanOn };

interface LoadOptions {
  backend?: 'mnn' | 'qnn' | 'auto' | 'sd';
  modelId?: string;
  attentionVariant?: 'split_einsum' | 'original';
}

const DEFAULT_THREADS = 4;
const picturesFolder = () => `${RNFS.DocumentDirectoryPath}/generated_images`;
const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/**
 * Pictures on this phone, through OGAI-E's run({ type: 'image' }): the app's words, folder and record around it. Which
 * engine and chip draws, its progress, its previews and stopping it are OGAI-E's.
 */
class LocalDreamGeneratorService {
  /** The model as it was asked for, and the folder the app knows it by. */
  private asked: { folder: string; threads: number; placement: Placement } | null = null;
  private generating = false;
  private stopper: AbortController | null = null;

  async isModelLoaded(): Promise<boolean> {
    return loadedModel('image')?.ready === true;
  }

  async getLoadedModelPath(): Promise<string | null> {
    return (await this.isModelLoaded()) ? this.asked?.folder ?? null : null;
  }

  async loadModel(modelPath: string, threads: number = DEFAULT_THREADS, opts: LoadOptions = {}): Promise<boolean> {
    if (this.generating) throw new Error('Image generation is running.');
    const model = await this.mainFile(modelPath, opts);
    const settings = { threads, ...(opts.attentionVariant ? { attention: opts.attentionVariant } : {}) };
    // The person can keep an MNN model off the graphics chip. Everything else goes where OGAI-E finds it fastest.
    const offGpu = model.endsWith('.mnn') && useAppStore.getState().settings.imageUseOpenCL === false;
    const placement: Placement = { type: 'image', model, ...(offGpu ? { device: 'cpu' } : {}), load: settings };
    this.asked = { folder: modelPath, threads, placement };
    if (Platform.OS === 'android') await this.removeOldLibraries();
    const { ran_on } = await load(placement);
    logger.log(`[IMAGE] loaded ${JSON.stringify(ran_on)}`);
    return true;
  }

  /** Earlier versions unpacked their own copy of Qualcomm's libraries, about 170 MB. OGAI-E brings them now. */
  private async removeOldLibraries(): Promise<void> {
    const old = `${RNFS.DocumentDirectoryPath}/runtime_libs`;
    if (await RNFS.exists(old)) await RNFS.unlink(old).catch(error => logger.warn('[IMAGE] old libraries stayed:', error));
  }

  private async mainFile(folder: string, { backend, modelId }: LoadOptions): Promise<string> {
    if (backend === 'sd') {
      const integrity = await validateImageModelDir(folder, 'sd');
      if (!integrity.complete) throw new Error(`The image model pack is incomplete: ${integrity.missing.join(', ')}`);
      return (await resolveSDImagePack(modelId ?? folder.split('/').pop() ?? '', folder)).weight;
    }
    const model = await pictureModelIn(folder);
    if (!model) throw new Error('The image model is incomplete. Remove it and download it again.');
    return model;
  }

  /** The model is loaded, and OGAI-E put it on the graphics chip. */
  isOnGpu(): boolean {
    const held = loadedModel('image');
    return !!held && held.ran_on.device !== 'cpu' && held.ran_on.device !== 'hexagon';
  }

  getLoadedThreads(): number | null {
    return loadedModel('image') ? this.asked?.threads ?? null : null;
  }

  async unloadModel(): Promise<boolean> {
    try {
      return await freePictureMemory();
    } catch (e) {
      logger.log('[IMAGE] unload failed:', e);
      return false;
    }
  }

  async generateImage(
    params: ImageGenerationParams & { previewInterval?: number },
    onProgress?: ProgressCallback,
    onPreview?: PreviewCallback,
  ): Promise<DrawnImage> {
    if (this.generating) throw new Error('Image generation already in progress');
    const prompt = (params.prompt || '').trim();
    if (!prompt) throw new Error('Cannot generate image with an empty prompt');
    if (!this.asked) throw new Error('No image model is loaded');

    const { placement } = this.asked;
    const request = {
      ...placement,
      type: 'image' as const,
      // No room for the graphics chip right now (mnnGpuRoom): the CPU draws this one.
      ...(params.useOpenCL === false && placement.model.endsWith('.mnn') ? { device: 'cpu' as const } : {}),
      input: {
        // A picture of a person asks for clothes (see withClothing); the Gallery keeps the words the person typed.
        prompt: withClothing(prompt),
        // Every local model is told to keep people clothed; the person's own negative words come first.
        negative_prompt: withSafetyNegative(params.negativePrompt),
        steps: params.steps || 8,
        guidance: params.guidanceScale || 7.5,
        width: params.width || 512,
        height: params.height || 512,
        ...(params.seed === undefined ? {} : { seed: params.seed }),
      },
      params: { folder: picturesFolder(), preview_every: params.previewInterval ?? 2 },
    };
    this.generating = true;
    const stopper = new AbortController();
    this.stopper = stopper;
    const draw = () =>
      run(request, {
        signal: stopper.signal,
        onProgress: progress => {
          if (progress.phase !== 'drawing') return;
          const { step = 0, total = params.steps || 8, preview } = progress;
          onProgress?.({ step, totalSteps: total, progress: step / total });
          if (preview) onPreview?.({ previewPath: preview.replace(/^file:\/\//, ''), step, totalSteps: total });
        },
      });
    try {
      return this.record(params, await draw().catch(error => this.drawnElsewhere(error, stopper, draw)));
    } finally {
      this.generating = false;
      this.stopper = null;
    }
  }

  /**
   * A graphics chip that fails costs time, never the picture: OGAI-E remembers the failure, and asked again it draws on
   * the CPU. The model was put on that chip by load(), so it leaves asking again to us.
   */
  private async drawnElsewhere(error: unknown, stopper: AbortController, draw: () => Promise<ImageResult>): Promise<ImageResult> {
    const held = loadedModel('image');
    if (stopper.signal.aborted || codeOf(error) === 'stopped' || held?.ran_on.runtime !== 'mnn' || held.ran_on.device === 'cpu') throw error;
    logger.warn(`[IMAGE] the graphics chip could not draw it (${String(error)}); the CPU draws it`);
    return draw();
  }

  private record(params: ImageGenerationParams, result: ImageResult): DrawnImage {
    const [picture] = result.data;
    logger.log(`[IMAGE] drawn ${JSON.stringify({ ms: result.timings.ms, ran_on: result.ran_on })}`);
    return {
      id: picture.path.slice(picture.path.lastIndexOf('/') + 1).replace(/\.png$/, ''),
      prompt: params.prompt,
      negativePrompt: params.negativePrompt,
      imagePath: picture.path,
      width: picture.width,
      height: picture.height,
      steps: result.steps,
      seed: picture.seed,
      ranOn: result.ran_on,
      modelId: '',
      // ISO-8601, the one form every consumer of this field can read - the gallery's date, and the
      // sync descriptor that a peer validates with Date.parse. Epoch milliseconds as text passes the
      // `string` type and fails every reader.
      createdAt: new Date().toISOString(),
    };
  }

  async cancelGeneration(): Promise<boolean> {
    this.stopper?.abort();
    return true;
  }

  isGenerating(): boolean {
    return this.generating;
  }

  /** The pictures on this phone's disk, for one the Gallery lost track of. */
  async getGeneratedImages(): Promise<GeneratedImage[]> {
    try {
      return (await RNFS.readDir(picturesFolder()))
        .filter(file => file.isFile() && file.name.endsWith('.png'))
        .map(file => ({
          id: file.name.replace(/\.png$/, ''),
          prompt: '',
          imagePath: file.path,
          width: 512,
          height: 512,
          steps: 20,
          seed: 0,
          modelId: '',
          createdAt: new Date(file.mtime ?? Date.now()).toISOString(),
        }));
    } catch {
      return []; // No picture has been made yet.
    }
  }

  async deleteGeneratedImage(imageId: string, storedImagePath?: string): Promise<boolean> {
    if (!imageId || imageId.includes('/') || imageId.includes('\0')) return false;
    let path: string | null = `${picturesFolder()}/${imageId}.png`;
    if (storedImagePath !== undefined) {
      const syncedPath = resolveOwnedDocumentPath(
        storedImagePath,
        `${RNFS.DocumentDirectoryPath}/shared_files`,
      );
      if (syncedPath && !syncedPath.includes('\0')) {
        if (await RNFS.exists(syncedPath)) await RNFS.unlink(syncedPath);
        return true;
      }
      path = resolveOwnedDocumentPath(storedImagePath, picturesFolder());
      // Local generation writes <id>.png; remote generation can also save .jpg or .webp.
      const extension = /\.(png|jpe?g|webp)$/i.exec(path ?? '')?.[1]?.toLowerCase();
      if (!path || !extension || path !== `${picturesFolder()}/${imageId}.${extension}`) return false;
    }
    if (await RNFS.exists(path)) await RNFS.unlink(path);
    return true;
  }

  async clearOpenCLCache(modelPath: string): Promise<number> {
    return preparePictureGpuAgain(modelPath);
  }

  async hasKernelCache(modelPath: string): Promise<boolean> {
    return pictureGpuReady(modelPath);
  }
}

export const localDreamGeneratorService = new LocalDreamGeneratorService();
