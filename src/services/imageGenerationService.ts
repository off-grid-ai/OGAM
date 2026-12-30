import { localDreamGeneratorService as onnxImageGeneratorService } from './localDreamGenerator';
import { activeModelService } from './activeModelService';
import { useAppStore } from '../stores';
import { GeneratedImage } from '../types';
import logger from '../utils/logger';
import { generateId } from '../utils/generateId';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { runRemoteImageGeneration } from './remoteImageGeneration';
import {
  BLOCKED_IMAGE_MESSAGE,
  BLOCKED_PROMPT_MESSAGE,
  ContentBlockedError,
  checkImagePrompt,
  screenGeneratedImage,
} from './contentSafety';
import { resolveMobileImageParameters } from './imageParameterPolicy';
import {
  compilesOnFirstRun,
  generationProgressStatus,
  imagePhaseTransitionLog,
} from './imageGenerationHelpers';
import {
  cancelImagePromptEnhancement,
  enhanceImagePrompt,
} from './imagePromptEnhancement';
import {
  completedImageGenerationState,
  saveImageGenerationResult,
} from './imageGenerationResult';
import { clearModelFailureIn, reportModelFailure } from './modelFailureHandler';
import { reasonFromLoadError } from './modelFailureReasons';
import { isOverridableMemoryError, ModelTooBigForPhoneError } from './modelLoadErrors';
import {
  isInFlight,
  ImageGenerationState,
  ImageGenerationListener,
  GenerateImageParams,
  ActiveImageModel,
  RunGenerationOptions,
} from './imageGenerationTypes';
import { featureUsed, generationStarted, type ModelFacts } from './analytics/analytics';
import { imageModelFacts, REMOTE_MODEL_FACTS } from './analytics/modelFacts';
import { noteTurnNotGood } from '../utils/sharePrompt';
import { loadPhoneFacts, mnnUsesGpu } from './ogaiEngine';
import { gpuHasRoomFor } from './mnnGpuRoom';

export { isInFlight } from './imageGenerationTypes';
export type {
  ImageGenPhase,
  ImageGenerationState,
} from './imageGenerationTypes';

/** The least time "Freeing memory..." stays up: long enough to read, and for the OS to take the memory back. */
const FREE_MEMORY_MIN_MS = 800;

interface GenerateImageOptions {
  /** "Run anyway": load past the memory budget. */
  override?: boolean;
  /** "Free memory & retry": unload this app's models first, and say so while it happens. */
  freeMemoryFirst?: boolean;
}

/**
 * One generate request. Cancel and the remote request belong to the request, not the service, so
 * a cancelled request that is still unwinding can never read the next request's flag, clear its
 * controller or write its progress.
 */
interface ImageJob {
  conversationId: string | null;
  cancelled: boolean;
  remoteRequest: AbortController | null;
  /** Settles when the request has fully ended, whatever its outcome. */
  settled: Promise<unknown>;
  /** Why it failed: the error itself (with the engine's code), so analytics reports the code and not
   *  the bare "error" a message string gives. Most image failures carried no code until this. */
  failure?: unknown;
}

class ImageGenerationService {
  // The ONLY stored state is `phase` (+ the data fields). `isGenerating` is NOT
  // stored — there's no second source to desync. It's computed from phase in
  // getState() (see below) for back-compat readers.
  private state: Omit<ImageGenerationState, 'isGenerating'> = {
    phase: 'idle',
    progress: null,
    status: null,
    previewPath: null,
    prompt: null,
    conversationId: null,
    messageId: null,
    error: null,
    result: null,
  };

  private readonly listeners: Set<ImageGenerationListener> = new Set();
  /** The latest request. A deleted chat waits for its own job; only this job may publish state. */
  private job: ImageJob | null = null;
  /** Models whose picture failed on the graphics chip since the app opened: the CPU draws them. */
  private readonly gpuFailed = new Set<string>();
  /** Last generate request, so a failure card's Retry button can re-run it. */
  private _lastParams: GenerateImageParams | null = null;

  /** Public snapshot: isGenerating is computed from phase, never stored. */
  getState(): ImageGenerationState {
    return { ...this.state, isGenerating: isInFlight(this.state.phase) };
  }

  isGeneratingFor(conversationId: string): boolean {
    return (
      isInFlight(this.state.phase) &&
      this.state.conversationId === conversationId
    );
  }

  subscribe(listener: ImageGenerationListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(): void {
    const state = this.getState();
    this.listeners.forEach(listener => listener(state));
  }

  private updateState(partial: Partial<ImageGenerationState>): void {
    // Strip any derived field a caller might pass — phase is the only stored truth.
    const { isGenerating: _ignored, ...rest } = partial;
    const prevPhase = this.state.phase;
    this.state = { ...this.state, ...rest };
    // [IMG-SM] state-machine trace (kept forever, like [TTS-SM]): every phase
    // transition logs one line so one repro reads as a linear state machine and a
    // silent stall/flash is never undiagnosable again.
    if ('phase' in partial && this.state.phase !== prevPhase) {
      logger.log(imagePhaseTransitionLog(prevPhase, this.state));
    }
    this.notifyListeners();
  }

  /** True while `job` is the latest request and nobody cancelled it. */
  private isLive(job: ImageJob): boolean {
    return this.job === job && !job.cancelled;
  }

  /** Publish state for `job` only while it is live, so a cancelled request stays silent. */
  private updateFor(job: ImageJob, partial: Partial<ImageGenerationState>): void {
    if (this.isLive(job)) this.updateState(partial);
  }

  /** A request that noticed its cancel returns the card to idle, unless a newer request owns it. */
  private resetFor(job: ImageJob): null {
    if (this.job === job) this.resetState();
    return null;
  }

  /** Fail `job`; a cancelled or replaced request shows no failure card. */
  private failFor(
    job: ImageJob,
    error: string,
    opts?: { cause?: unknown; remote?: boolean },
  ): null {
    if (!this.isLive(job)) return null;
    job.failure = opts?.cause ?? error;
    return this._fail(error, job.conversationId, opts);
  }

  /** Own the terminal error state and its retry actions. */
  /** `conversationId` is the failing request's own chat: an early failure (no model, a refused prompt)
   *  comes before the state names the new request, so the state still holds the previous chat. */
  private _fail(error: string, conversationId: string | null, opts?: { cause?: unknown; remote?: boolean }): null {
    // Where it failed decides the title: a model that loaded and then could not draw did not fail to load.
    const failedWhileDrawing = this.state.phase === 'generating';
    this.updateState({
      phase: 'error',
      progress: null,
      status: null,
      previewPath: null,
      error,
    });
    // On a memory-pressure failure the card offers "Free memory & retry" — so the retry
    // must ACTUALLY free memory (eject resident models) before re-running, not just
    // re-run into the same wall. Derive memory-pressure from the SAME single source the
    // card's label uses (reasonFromLoadError) so the label and the eject can never
    // disagree — no second regex to drift.
    // A model this phone can never hold says so in its cause: no retry can help it.
    const tooBig = reasonFromLoadError(opts?.cause) === 'too-big-for-phone';
    const memoryPressure = !tooBig && reasonFromLoadError(error) === 'insufficient-memory';
    // A prompt the filter refused would be refused again: no Retry, and the title says so. A finished
    // picture the check refused is one draw of many: Try again draws a new one with a new seed (the check can
    // mark a clothed person, 2026-12-20).
    const blocked = opts?.cause instanceof ContentBlockedError;
    const pictureBlocked = blocked && error === BLOCKED_IMAGE_MESSAGE;
    // The request that failed, taken now: a later picture in another chat replaces _lastParams, and its
    // Retry must still draw this one.
    const reportedAt = this._lastParams?.firstFailedAt ?? Date.now();
    const failed = this._lastParams && { ...this._lastParams, firstFailedAt: reportedAt };
    const onRetry = failed && (!blocked || pictureBlocked) && !tooBig
      ? async () => {
          const last = failed;
          await this.generateImage(
            pictureBlocked ? { ...last, seed: undefined } : last,
            memoryPressure && !opts?.remote ? { freeMemoryFirst: true } : undefined,
          );
        }
      : undefined;
    // Load Anyway: only when the cause is the overridable memory gate. Re-run the last
    // request forcing the image-model load past the budget (override evicts every
    // evictable resident, then loads). reportModelFailure ignores onLoadAnyway unless
    // the cause is actually overridable, so passing it here is safe for other errors.
    const onLoadAnyway =
      isOverridableMemoryError(opts?.cause) && failed
        ? async () => {
            await this.generateImage(failed, {
              override: true,
            });
          }
        : undefined;
    // Report with the typed cause (not the wrapped string) so the overridable
    // discriminant survives; `message` keeps the user-facing wrapped text.
    const drawFailed = failedWhileDrawing && !opts?.remote && !memoryPressure && !tooBig;
    reportModelFailure('image', opts?.cause ?? error, {
      message: error,
      title: blocked
        ? 'Image not made'
        : opts?.remote ? 'Remote image error' : drawFailed ? "Image model: Couldn't make the image" : undefined,
      remote: opts?.remote,
      onRetry,
      onLoadAnyway,
      conversationId,
      reportedAt,
    });
    return null;
  }

  private _setEnhancementState(
    job: ImageJob,
    params: GenerateImageParams,
    status: string,
  ): void {
    this.updateFor(job, {
      phase: 'enhancing',
      prompt: params.prompt,
      conversationId: params.conversationId || null,
      status,
      previewPath: null,
      progress: null,
      error: null,
      result: null,
    });
  }

  private async _enhancePrompt(
    job: ImageJob,
    params: GenerateImageParams,
  ): Promise<string> {
    const prompt = await enhanceImagePrompt(
      params,
      status => this._setEnhancementState(job, params, status),
      () => !this.isLive(job),
    );
    // A rewrite never blocks a prompt the person's own words pass: the enhancer adds words of its own
    // ("sensual", "voluptuous") to plain asks like "beautiful tall blonde". Draw from their words instead.
    const words = this.promptAllowed(prompt) ? prompt : params.prompt;
    // The style goes on last: the enhancer rewrites the person's words, never the style's.
    return params.styleWords ? `${words.trim()}, ${params.styleWords}` : words;
  }

  private async _ensureImageModelLoaded(
    job: ImageJob,
    activeImageModelId: string | null,
    activeImageModel: ActiveImageModel,
    opts: GenerateImageOptions & { desiredThreads: number },
  ): Promise<boolean> {
    const isImageModelLoaded = await onnxImageGeneratorService.isModelLoaded();
    const loadedPath = await onnxImageGeneratorService.getLoadedModelPath();
    const loadedThreads = onnxImageGeneratorService.getLoadedThreads();
    const needsThreadReload =
      loadedThreads == null || loadedThreads !== opts.desiredThreads;
    if (
      isImageModelLoaded &&
      loadedPath === activeImageModel.modelPath &&
      !needsThreadReload
    )
      return true;
    if (!activeImageModelId) {
      this.failFor(job, 'No image model selected');
      return false;
    }
    try {
      this.updateFor(job, {
        phase: 'loading',
        status: `Loading ${activeImageModel.name}...`,
      });
      await activeModelService.loadImageModel(
        activeImageModelId,
        undefined,
        opts.override ? { override: true } : undefined,
      );
      return true;
    } catch (error: any) {
      // A request cancelled while its model loads ends without an error card.
      if (job.cancelled || !this.isLive(job)) {
        this.resetFor(job);
        return false;
      }
      // Pass the TYPED error as `cause` — an OverridableMemoryError here is what lets
      // the failure card offer "Load Anyway". Stringifying it (as before) hid it.
      this.failFor(
        job,
        error instanceof ModelTooBigForPhoneError
          ? error.message
          : opts.freeMemoryFirst && isOverridableMemoryError(error)
            ? `Still not enough memory for ${activeImageModel.name}, even after trying to unload this app's other models. Close other apps and try again, or choose a smaller model.`
            : `Failed to load image model: ${error?.message || 'Unknown error'}`,
        { cause: error },
      );
      return false;
    }
  }

  private async _runGenerationAndSave(
    job: ImageJob,
    opts: RunGenerationOptions,
  ): Promise<GeneratedImage | null> {
    const {
      params,
      enhancedPrompt,
      activeImageModel,
      steps,
      guidanceScale,
      imageWidth,
      imageHeight,
      useOpenCL,
    } = opts;

    // The first generation for a model compiles/warms the backend and takes minutes (4 on an Adreno 735).
    // This is platform-agnostic: on iOS the CoreML model compiles on first use, on
    // Android the OpenCL kernels compile. The persisted `warmedImageModels` flag is
    // the single cross-platform signal (so the notice shows once on every device);
    // the OpenCL kernel-cache check is an extra Android signal in case the cache was
    // cleared after the flag was set.
    const compiles = compilesOnFirstRun(activeImageModel.backend, useOpenCL);
    let isFirstRun = compiles && !useAppStore
      .getState()
      .warmedImageModels.includes(activeImageModel.id);
    if (useOpenCL && compiles) {
      try {
        const hasCache = await onnxImageGeneratorService.hasKernelCache(
          activeImageModel.modelPath,
        );
        isFirstRun = isFirstRun || !hasCache;
      } catch (e) {
        // If check fails, don't add a false first-run signal (keep the warmed-flag result).
        logger.warn('[ImageGen] Failed to check for OpenCL kernel cache:', e);
      }
    }

    this.updateFor(job, {
      phase: 'generating',
      status: activeImageModel.backend === 'sd' ? 'Processing image prompt...' : isFirstRun
        ? 'Optimizing GPU for your device (a few minutes, one-time)...'
        : 'Starting image generation...',
    });
    const startTime = Date.now();
    let drawn = false;
    try {
      const result = await onnxImageGeneratorService.generateImage(
        {
          prompt: enhancedPrompt,
          negativePrompt: params.negativePrompt || '',
          steps,
          guidanceScale,
          seed: params.seed,
          width: imageWidth,
          height: imageHeight,
          previewInterval: params.previewInterval ?? 2,
          useOpenCL,
        },
        progress => {
          if (!this.isLive(job)) return;
          const displayStep = Math.min(progress.step, steps);
          // Once steps are advancing it IS generating — don't mislabel it "GPU
          // optimization" (which read as if generation hadn't started). On the first run
          // the GPU is still warming, so note that as a one-time aside, not the headline.
          const status = generationProgressStatus(
            displayStep,
            steps,
            isFirstRun,
          );
          this.updateState({
            progress: { step: displayStep, totalSteps: steps },
            status,
          });
        },
        preview => {
          if (!this.isLive(job)) return;
          const displayStep = Math.min(preview.step, steps);
          this.updateState({
            previewPath: `file://${preview.previewPath}?t=${Date.now()}`,
            status: `Refining image (${displayStep}/${steps})...`,
          });
        },
      );
      drawn = true;
      if (!this.isLive(job) || !result?.imagePath) {
        if (result?.imagePath) await this.discardStopped(result, activeImageModel.id, params.conversationId);
        return this.resetFor(job);
      }
      // No image reaches the screen, the Gallery or a chat before the on-device safety check.
      this.updateState({ previewPath: null, status: 'Checking image...' });
      const removeImage = () => onnxImageGeneratorService.deleteGeneratedImage(result.id, result.imagePath);
      const safe = await screenGeneratedImage(result.imagePath, removeImage);
      if (!safe) return this.failFor(job, BLOCKED_IMAGE_MESSAGE, { cause: new ContentBlockedError(BLOCKED_IMAGE_MESSAGE) });
      if (!this.isLive(job)) {
        await removeImage().catch(() => false);
        return this.resetFor(job);
      }
      // Publish the result message BEFORE announcing 'done': whoever reacts to 'done' (voice mode
      // speaks the finished turn) reads the chat, and the reply must already be in it.
      if (opts.movedFromGpu) result.device ??= 'cpu';
      const saved = saveImageGenerationResult(result, {
        params,
        activeImageModel,
        messageId: this.state.messageId,
        steps,
        guidanceScale,
        useOpenCL: useOpenCL || opts.movedFromGpu === true,
        startTime,
      });
      this.updateState(completedImageGenerationState(result));
      return await saved;
    } catch (error: any) {
      const errorMsg = error?.message || 'Image generation failed';
      if (errorMsg.includes('cancelled') || !this.isLive(job)) {
        this.resetFor(job);
      } else if (opts.onGpuFailed && !drawn) {
        logger.warn(`[ImageGenerationService] The GPU could not draw it (${errorMsg}); drawing on the CPU`);
        return opts.onGpuFailed();
      } else {
        logger.error('[ImageGenerationService] Generation error:', error);

        // If the pipeline crashed or the model was unloaded, surface a
        // user-friendly message and allow retry (model will auto-reload).
        const isPipelineCrash =
          errorMsg.includes('Pipeline failed') ||
          errorMsg.includes('unloaded') ||
          errorMsg.includes('ERR_NO_MODEL') ||
          errorMsg.includes('TextEncoder');
        const userMessage = isPipelineCrash
          ? 'Image generation failed — the model encountered an error and was unloaded. Please try again.'
          : errorMsg;

        this.failFor(job, userMessage, { cause: error });
      }
      return null;
    }
  }

  /**
   * Generate an image. Runs independently of UI lifecycle.
   * If conversationId is provided, the result will be added as a chat message.
   */
  async generateImage(
    params: GenerateImageParams,
    opts?: GenerateImageOptions,
  ): Promise<GeneratedImage | null> {
    if (isInFlight(this.state.phase) || (this.job && !this.job.cancelled) || onnxImageGeneratorService.isGenerating()) {
      logger.log(
        '[ImageGenerationService] Already generating, ignoring request',
      );
      return null;
    }
    // A cancelled request may still be unwinding (a text model mid-load, a native cancel). It owns
    // its own flag and controller and publishes nothing once replaced, so the new request starts now.
    const job: ImageJob = {
      conversationId: params.conversationId || null,
      cancelled: false,
      remoteRequest: null,
      settled: Promise.resolve(),
    };
    this.job = job;
    this._lastParams = params; // so a failure card's Retry can re-run this exact request
    // A new picture in this chat: its old failure card no longer applies. Other chats keep theirs.
    clearModelFailureIn('image', job.conversationId);
    featureUsed('image_generation');
    const endAnalytics = generationStarted('image', this.analyticsFacts());
    const run = this._generate(job, params, opts);
    job.settled = run.catch(() => null);
    try {
      const result = await run;
      if (result) endAnalytics('done');
      else {
        endAnalytics(job.cancelled ? 'stopped' : 'failed', { error: job.failure ?? this.state.error ?? undefined });
        // A picture that failed or was stopped: the rating ask waits for a new run of good ones.
        noteTurnNotGood();
      }
      return result;
    } catch (error) {
      endAnalytics(job.cancelled ? 'stopped' : 'failed', { error });
      throw error;
    } finally {
      if (this.job === job) this.job = null;
    }
  }

  /** Whether a prompt may go to an image model (contentSafety). */
  private promptAllowed(prompt: string): boolean {
    const verdict = checkImagePrompt(prompt);
    if (!verdict.allowed) logger.warn(`[ContentSafety] prompt blocked (${verdict.match})`);
    return verdict.allowed;
  }

  /** The image route this request will use, in the spec's terms. */
  private analyticsFacts(): ModelFacts {
    if (useRemoteServerStore.getState().getActiveRemoteMediaServer('image')?.mediaModels?.image) {
      return REMOTE_MODEL_FACTS;
    }
    const { activeImageModelId, downloadedImageModels } = useAppStore.getState();
    return imageModelFacts(downloadedImageModels.find(m => m.id === activeImageModelId));
  }

  private async _generate(
    job: ImageJob,
    params: GenerateImageParams,
    opts?: GenerateImageOptions,
  ): Promise<GeneratedImage | null> {
    if (!this.promptAllowed(params.prompt)) {
      // The refusal belongs to this request: nothing of the previous image stays in the state.
      this.updateFor(job, { prompt: params.prompt, conversationId: params.conversationId || null, messageId: null, result: null });
      return this.failFor(job, BLOCKED_PROMPT_MESSAGE, { cause: new ContentBlockedError(BLOCKED_PROMPT_MESSAGE) });
    }
    const remoteServer = useRemoteServerStore
      .getState()
      .getActiveRemoteMediaServer('image');
    if (remoteServer?.mediaModels?.image) {
      const enhancedPrompt = await this._enhancePrompt(job, params);
      if (!this.isLive(job)) return this.resetFor(job);
      if (!this.promptAllowed(enhancedPrompt)) return this.failFor(job, BLOCKED_PROMPT_MESSAGE, { cause: new ContentBlockedError(BLOCKED_PROMPT_MESSAGE) });
      return runRemoteImageGeneration(params, remoteServer, {
        updateState: state => this.updateFor(job, state),
        fail: (message, cause) => this.failFor(job, message, { cause, remote: true }),
        isCancelled: () => !this.isLive(job),
        setRequest: controller => {
          job.remoteRequest = controller;
          // Cancelled between the check and the request: stop it before it is sent.
          if (controller && job.cancelled) controller.abort();
        },
      }, { ...opts, enhancedPrompt });
    }
    const { settings, activeImageModelId, downloadedImageModels } =
      useAppStore.getState();
    const activeImageModel = downloadedImageModels.find(
      m => m.id === activeImageModelId,
    );
    if (!activeImageModel) return this.failFor(job, 'No image model selected');

    const messageId = params.conversationId ? generateId() : null;

    const imageParameters = resolveMobileImageParameters(
      activeImageModel,
      settings,
      params,
    );
    const { steps, guidanceScale } = imageParameters;
    const imageWidth = imageParameters.size;
    const imageHeight = imageParameters.size;

    this.updateFor(job, {
      phase: settings.enhanceImagePrompts ? 'enhancing' : 'loading',
      prompt: params.prompt,
      conversationId: params.conversationId || null,
      messageId,
      status: settings.enhanceImagePrompts
        ? 'Preparing prompt enhancement...'
        : 'Preparing image generation...',
      previewPath: null,
      progress: null,
      error: null,
      result: null,
    });

    if (opts?.freeMemoryFirst) {
      this.updateFor(job, { phase: 'loading', status: 'Freeing memory...' });
      await Promise.all([
        activeModelService.ejectAll().catch(() => {}),
        new Promise<void>(resolve => setTimeout(resolve, FREE_MEMORY_MIN_MS)),
      ]);
      if (!this.isLive(job)) return this.resetFor(job);
    }

    const enhancedPrompt = await this._enhancePrompt(job, params);
    logger.log(
      '[ImageGen] enhanceImagePrompts setting:',
      settings.enhanceImagePrompts,
    );
    // Stop can arrive while prompt enhancement owns the text engine. Do not clear that request and
    // continue into the image model after the user already pressed X.
    if (!this.isLive(job)) return this.resetFor(job);
    // The enhancer and the style add words of their own: they pass the same filter.
    if (!this.promptAllowed(enhancedPrompt)) return this.failFor(job, BLOCKED_PROMPT_MESSAGE, { cause: new ContentBlockedError(BLOCKED_PROMPT_MESSAGE) });

    // Establish the generating state unconditionally — not only when enhancement
    // is off. When enhancement is ON but _enhancePrompt bailed early (e.g. no text
    // model loaded, so enhancement was skipped), it never set isGenerating, so the
    // in-progress card never appeared. Setting it here fixes that; on the
    // enhancement-ran path this just swaps the 'Enhancing…' status for 'Preparing…'
    // before the image model loads.
    this.updateFor(job, {
      phase: 'loading',
      prompt: params.prompt,
      conversationId: params.conversationId || null,
      status: 'Preparing image generation...',
      previewPath: null,
      progress: null,
      error: null,
      result: null,
    });

    const loaded = await this._ensureImageModelLoaded(
      job,
      activeImageModelId,
      activeImageModel,
      { ...opts, desiredThreads: settings.imageThreads ?? 4 },
    );
    if (!loaded) return null;
    // Which chip may draw it, and what the picture's record says about where it ran.
    await loadPhoneFacts().catch(error => logger.warn(`[OGAI-E] phone facts unavailable: ${String(error)}`));
    if (!this.isLive(job)) return this.resetFor(job);

    const asksForGpu = mnnUsesGpu(settings.imageUseOpenCL);
    const useOpenCL = asksForGpu && (activeImageModel.backend !== 'mnn'
      || (!this.gpuFailed.has(activeImageModel.id) && await gpuHasRoomFor(activeImageModel)));
    if (asksForGpu && !useOpenCL) logger.log('[ImageGen] no room for the GPU, or it failed before: the CPU draws this picture');
    if (!this.isLive(job)) return this.resetFor(job);
    const run = {
      params,
      enhancedPrompt,
      activeImageModel,
      steps,
      guidanceScale,
      imageWidth,
      imageHeight,
    };
    return this._runGenerationAndSave(job, {
      ...run,
      useOpenCL,
      // A graphics chip that fails costs time, never the picture: a fresh engine draws it on the CPU.
      onGpuFailed: useOpenCL && activeImageModel.backend === 'mnn' ? async () => {
        this.gpuFailed.add(activeImageModel.id);
        this.updateFor(job, { phase: 'loading', status: 'Preparing image generation...', progress: null, previewPath: null });
        await activeModelService.unloadImageModel(true).catch(() => {});
        const ready = await this._ensureImageModelLoaded(job, activeImageModelId, activeImageModel, { ...opts, desiredThreads: settings.imageThreads ?? 4 });
        return ready ? this._runGenerationAndSave(job, { ...run, useOpenCL: false, movedFromGpu: true }) : null;
      } : undefined,
    });
  }

  /**
   * Cancel the request drawing an image for this conversation and wait until it has ended. Deleting
   * a chat calls this first, so no image is saved for the chat after its images are removed.
   */
  async cancelGenerationFor(conversationId: string): Promise<void> {
    const job = this.job;
    if (job?.conversationId !== conversationId) return;
    await this.cancelGeneration();
    await job.settled;
  }

  /** A stopped image is removed; one the phone cannot remove is kept only once it passes the check. */
  private async discardStopped(result: GeneratedImage, modelId: string, conversationId?: string): Promise<void> {
    const remove = () => onnxImageGeneratorService.deleteGeneratedImage(result.id, result.imagePath);
    const removed = await remove().catch(() => false);
    if (removed || !(await screenGeneratedImage(result.imagePath, remove))) return;
    result.modelId = modelId;
    if (conversationId) result.conversationId = conversationId;
    useAppStore.getState().addGeneratedImage(result);
    logger.warn('[ImageGen] could not remove a cancelled image; kept in Gallery');
  }

  async cancelGeneration(): Promise<void> {
    const job = this.job;
    if (!isInFlight(this.state.phase)) {
      // Started but not yet showing progress: the run checks its job before each step.
      if (job) job.cancelled = true;
      return;
    }
    if (job) {
      job.cancelled = true;
      job.remoteRequest?.abort();
    }
    // While enhancing, the job waits on a text request that the image backends cannot stop.
    const enhancement =
      this.state.phase === 'enhancing' ? cancelImagePromptEnhancement() : null;
    // Publish the terminal while conversation identity is still present. Sync subscribers run
    // synchronously, so every peer can remove its live image card before native cancellation waits.
    this.updateState({
      phase: 'cancelled',
      progress: null,
      status: null,
      previewPath: null,
      error: null,
    });
    try {
      await enhancement;
      await onnxImageGeneratorService.cancelGeneration();
    } catch {
      /* Ignore */
    } finally {
      // A newer request may own the card by now; only clear what this cancel ended.
      if (!job || this.job === job) this.resetState();
    }
  }

  private resetState(): void {
    this.updateState({
      phase: 'idle',
      progress: null,
      status: null,
      previewPath: null,
      prompt: null,
      conversationId: null,
      messageId: null,
      error: null,
      // Keep result so the last generated image is still accessible
    });
  }
}

export const imageGenerationService = new ImageGenerationService();
