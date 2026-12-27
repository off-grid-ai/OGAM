import { savedPlace } from '../modalityBackends';
import { initLlama, loadLlamaModelInfo, LlamaContext } from 'llama.rn';
import { Platform } from 'react-native';
import { sha256 } from 'js-sha256';
import RNFS from 'react-native-fs';
import logger from '../../utils/logger';
import { activeEmbeddingModel, type EmbeddingModelSelection } from '../documents/store';
import { modelResidencyManager } from '../modelResidency';
import { besideReplies } from '../replySteps';
import { ensureNativeLogCapture, resetNativeLogCapture, recentNativeLog, loadFailure } from '../llmNativeLog';
import { hardwareService } from '../hardware';
import { remoteMediaRuntime } from '../remoteMediaRuntime';
import { useRemoteServerStore } from '../../stores/remoteServerStore';
import { cosine } from '../../utils/cosine';
import { isNpuSearchModel, openOnNpu, type NpuSearchModel } from '../onnxSearch';

export const EMBEDDING_MODEL_FILENAME = 'all-MiniLM-L6-v2-Q8_0.gguf';
const EMBEDDING_DIMENSION = 384;
const EMBEDDING_CTX_SIZE = 512;
/**
 * The shortest model context that holds a document chunk (@offgrid/rag CHUNK_CHARS: ~220 tokens, sized for
 * MiniLM's 256). XLM-R encoders such as Multilingual MiniLM declare 511 (514 positions less the padding
 * offset), so a 512 floor refused them.
 */
const EMBEDDING_MIN_CTX = 256;
/** Residency key for the embedding model so it's accounted for in the RAM budget. */
const EMBEDDING_RESIDENT_KEY = 'embedding';
/** Approx resident footprint: ~25MB Q8 weights + working set + 512-ctx KV. */
const EMBEDDING_RESIDENT_MB = 90;
/** Bound the native init so a stalled load can't hold the global load lock. */
const EMBEDDING_LOAD_TIMEOUT_MS = 30000;
/** A sentence every engine embeds, to check one against another. */
const CHECK_SENTENCE = 'Off Grid AI keeps your documents on your device.';
/** How close the NPU's vector must be to the CPU's: its whole-number copy scored 0.93 at worst on real passages. */
const NPU_MIN_MATCH = 0.9;
const LOAD_TIMEOUT_MESSAGE = 'Embedding model load timed out';

/**
 * Race `promise` against a timeout. On timeout the returned promise rejects so the
 * caller (and the global load lock it holds) is released; if the underlying promise
 * later resolves, `onOrphan` cleans up the now-orphaned result.
 */
function withTimeout<T>(promise: Promise<T>, opts: { ms: number; message: string; onOrphan: (v: T) => void }): Promise<T> {
  const { ms, message, onOrphan } = opts;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([
    promise.then(v => { clearTimeout(timer); return v; }),
    timeout,
  ]).catch(err => {
    promise.then(onOrphan).catch(() => { /* underlying load failed too — nothing to clean up */ });
    throw err;
  });
}

/** Texts sent to a server's search model in one request. */
const REMOTE_BATCH = 32;

class EmbeddingService {
  private context: LlamaContext | null = null;
  /** The same model on the NPU. `context` stays open beside it: it splits the text, and answers if the NPU stops. */
  private npu: NpuSearchModel | null = null;
  /** Set while the chosen search model runs on one of your servers instead of this phone. */
  private remote: { serverId: string; model: string } | null = null;
  private loading: Promise<void> | null = null;
  private operations: Promise<unknown> = Promise.resolve();
  private downloads: Promise<unknown> = Promise.resolve();
  private operationActive = false;
  private pendingModel: EmbeddingModelSelection | null | undefined;
  private dimension = EMBEDDING_DIMENSION;

  /** Hold this across vector creation AND index/cache reads or writes. */
  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operations.then(async () => {
      this.operationActive = true;
      try { return await operation(); } finally { this.operationActive = false; }
    });
    this.operations = next.catch(() => {});
    return next;
  }

  /** The model vectors come from now: the one being tried during a change, else the chosen one. */
  getModelId(): string {
    const selected = this.pendingModel !== undefined ? this.pendingModel : activeEmbeddingModel();
    // The built-in model keeps the id documents were already indexed with.
    return selected?.id ?? EMBEDDING_MODEL_FILENAME;
  }

  /** Caller holds the operation lock; failure leaves the stored model and index intact. */
  /** `signal` stops the change, including a test request a server is still answering. */
  async withRebuildModel<T>(model: EmbeddingModelSelection | null, rebuild: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.loading !== null) await this.loading;
    await this.unload();
    this.pendingModel = model;
    try {
      await this.load();
      await this.embed('Embedding compatibility test.', signal);
      return await rebuild();
    } catch (error) {
      await this.unload();
      throw error;
    } finally {
      this.pendingModel = undefined;
    }
  }

  async isModelDownloaded(candidate: { id: string; size: number; sha256?: string }): Promise<boolean> {
    const filePath = this.modelPath(candidate.id);
    if (!await RNFS.exists(filePath)) return false;
    return Number((await RNFS.stat(filePath)).size) === candidate.size &&
      (!candidate.sha256 || await RNFS.hash(filePath, 'sha256') === candidate.sha256);
  }

  /** Where a downloaded search model's file lives. */
  modelPath(id: string): string {
    return `${RNFS.DocumentDirectoryPath}/embedding-${sha256(id)}.${isNpuSearchModel(id) ? 'onnx' : 'gguf'}`;
  }

  /** Cheap check for the Models list: the file is on disk at its expected size (no hash). */
  async hasModelFile(candidate: { id: string; size: number }): Promise<boolean> {
    const filePath = this.modelPath(candidate.id);
    if (!await RNFS.exists(filePath)) return false;
    return Number((await RNFS.stat(filePath)).size) === candidate.size;
  }

  /** Delete a downloaded search model that is not in use. */
  async deleteModelFile(candidate: { id: string }): Promise<void> {
    if (activeEmbeddingModel()?.id === candidate.id)
      throw new Error('This search model is in use. Choose another one first.');
    const filePath = this.modelPath(candidate.id);
    // Whatever its size (a file that failed its check is the wrong size), and the partial file too.
    // A file that is not there is fine; one that will not delete is reported, so it is not forgotten.
    await Promise.all([filePath, `${filePath}.part`].map(async path => {
      if (await RNFS.exists(path)) await RNFS.unlink(path);
    }));
  }

  /** Download only. Activation and rebuilding require a separate confirmed RAG operation. */
  async downloadModel(
    candidate: { id: string; name: string; size: number; downloadUrl: string; sha256?: string },
    onProgress: (message: string) => void,
    signal: AbortSignal,
    onDownloadProgress?: (fraction: number) => void,
  ): Promise<EmbeddingModelSelection> {
    const next = this.downloads.then(() => this.downloadModelFile(candidate, onProgress, signal, onDownloadProgress));
    this.downloads = next.catch(() => {});
    return next;
  }

  private async downloadModelFile(
    candidate: { id: string; name: string; size: number; downloadUrl: string; sha256?: string },
    onProgress: (message: string) => void,
    signal: AbortSignal,
    onDownloadProgress?: (fraction: number) => void,
  ): Promise<EmbeddingModelSelection> {
    if (signal.aborted) throw new Error('Model download cancelled');
    if (!Number.isFinite(candidate.size) || candidate.size <= 0) {
      throw new Error('The embedding model has no valid file size.');
    }
    const filePath = this.modelPath(candidate.id);
    const selection = { id: candidate.id, name: candidate.name, size: candidate.size, filePath };
    if (await RNFS.exists(filePath)) {
      if (await this.isModelDownloaded(candidate)) {
        if (signal.aborted) throw new Error('Model download cancelled');
        onDownloadProgress?.(1);
        return selection;
      }
      if (activeEmbeddingModel()?.id === candidate.id) {
        throw new Error('The active model file is damaged. Select the built-in model, then download this model again.');
      }
      await RNFS.unlink(filePath);
    }
    const partial = `${filePath}.part`;
    const download = RNFS.downloadFile({
      fromUrl: candidate.downloadUrl, toFile: partial,
      progressInterval: 250,
      begin: () => { onProgress('Downloading embedding model...'); onDownloadProgress?.(0); },
      progress: progress => {
        const fraction = Math.min(1, progress.bytesWritten / candidate.size);
        onDownloadProgress?.(fraction);
        onProgress(`Downloading embedding model: ${Math.round(fraction * 100)}%`);
      },
    });
    const stop = () => RNFS.stopDownload(download.jobId);
    signal.addEventListener('abort', stop);
    try {
      if (signal.aborted) { stop(); throw new Error('Model change cancelled'); }
      const result = await download.promise;
      if (signal.aborted) throw new Error('Model change cancelled');
      if (result.statusCode !== 200 || Number((await RNFS.stat(partial)).size) !== candidate.size) {
        throw new Error('The model download is incomplete. Try again.');
      }
      if (candidate.sha256 && await RNFS.hash(partial, 'sha256') !== candidate.sha256) {
        throw new Error('The model file failed its integrity check. Try again.');
      }
      if (signal.aborted) throw new Error('Model download cancelled');
      await RNFS.moveFile(partial, filePath);
      onDownloadProgress?.(1);
      return selection;
    } finally {
      signal.removeEventListener('abort', stop);
      if (await RNFS.exists(partial)) await RNFS.unlink(partial);
    }
  }

  async load(): Promise<void> {
    if (this.context) return;
    if (this.loading !== null) return this.loading;

    this.loading = this.doLoad();
    try {
      await this.loading;
    } finally {
      this.loading = null;
    }
  }

  private async doLoad(): Promise<void> {
    const selected = this.pendingModel !== undefined ? this.pendingModel : activeEmbeddingModel();
    if (selected?.remote) {
      // Nothing loads on the phone: ask the server once, so the vector size is known.
      const remote = selected.remote;
      const [probe] = await this.embedRemote(remote, ['Embedding compatibility test.']);
      this.dimension = probe.length;
      this.remote = remote;
      logger.log(`[Embedding] Using ${remote.model} on a server (${probe.length} dimensions)`);
      return;
    }
    const npuModel = isNpuSearchModel(selected?.id) ? selected : null;
    const llamaModel = npuModel ? null : selected;
    // iOS can move the app container after a restore; derive its current path from the stable identity.
    const modelPath = llamaModel ? this.modelPath(llamaModel.id) : await this.ensureModelCopied();
    this.dimension = EMBEDDING_DIMENSION;
    let contextSize = EMBEDDING_CTX_SIZE;
    if (llamaModel) {
      const info = await loadLlamaModelInfo(modelPath) as Record<string, unknown>;
      // Only bidirectional BERT encoders with sentence pooling fit this runtime contract.
      // Decoder models and rerankers need different prompting/output handling.
      const contextLength = Number(info['bert.context_length']);
      if (info['general.architecture'] !== 'bert' ||
          ![1, 2].includes(Number(info['bert.pooling_type'])) ||
          !Number.isInteger(contextLength) || contextLength < EMBEDDING_MIN_CTX) {
        throw new Error(`Unsupported embedding model. Use a BERT GGUF text encoder with mean or CLS pooling and at least ${EMBEDDING_MIN_CTX} tokens.`);
      }
      const dimension = Number(info['bert.embedding_length']);
      if (!Number.isInteger(dimension) || dimension < 1) {
        throw new Error('This model has an unsupported embedding size.');
      }
      this.dimension = dimension;
      contextSize = Math.min(EMBEDDING_CTX_SIZE, contextLength);
    }
    logger.log('[Embedding] Loading embedding model...');
    // Load through the residency manager's global lock so this small RAG model
    // never initializes alongside another model load (the single load gateway).
    // The init is bounded by a timeout so a stalled native load (the
    // ThreadPool::startWorkers hang) releases the lock instead of wedging a
    // concurrent chat-model load and tripping the OS watchdog.
    this.context = await modelResidencyManager.runExclusive('load:embedding', async () => {
      const spec = {
        key: EMBEDDING_RESIDENT_KEY, type: 'embedding' as const,
        sizeMB: selected ? Math.ceil(selected.size / (1024 * 1024)) + 128 : EMBEDDING_RESIDENT_MB,
        canEvict: () => !this.operationActive,
      };
      if (selected && !(await modelResidencyManager.makeRoomFor(spec)).fits) {
        throw new Error('Not enough memory for this embedding model. Choose a smaller model.');
      }
      // rnllama reports every refused file as "Failed to load model"; llama.cpp's log says why.
      ensureNativeLogCapture();
      resetNativeLogCapture();
      // The GPU when Fastest settings found it correct here; the CPU otherwise, and as the fallback.
      const open = async (gpuLayers: number) => withTimeout(
        initLlama({
          model: modelPath,
          embedding: true,
          n_gpu_layers: gpuLayers,
          ...await hardwareService.loadDevices(gpuLayers),
          n_ctx: contextSize,
          n_batch: contextSize,
          n_threads: 2,
          use_mlock: false,
          use_mmap: true,
        } as any),
        {
          ms: EMBEDDING_LOAD_TIMEOUT_MS,
          message: LOAD_TIMEOUT_MESSAGE,
          onOrphan: (orphan) => { (orphan as LlamaContext)?.release?.().catch(() => {}); },
        },
      );
      const onGpu = !npuModel && savedPlace('embeddings') === 'gpu';
      const ctx = await open(onGpu ? 99 : 0).catch(error => {
        if (!onGpu) throw error;
        logger.warn('[Embedding] GPU load failed; using the CPU', error);
        return open(0);
      }).catch(error => {
        const message = error instanceof Error ? error.message : String(error);
        // A stalled load says nothing about the file.
        if (message === LOAD_TIMEOUT_MESSAGE) throw error;
        const nativeReason = recentNativeLog();
        throw loadFailure(contextSize, nativeReason ? `${message}\n\nllama.cpp: ${nativeReason}` : message);
      });
      // Register WHILE still holding the global load lock, so the embedding model's
      // footprint counts against the RAM budget atomically with the load. Registering
      // after runExclusive returns left a window where the model was in RAM but absent
      // from the residents set — a concurrent chat-model load could then over-admit
      // against stale free-RAM and OOM. It loads on the tiny MiniLM context and can be
      // evicted as a last-resort sidecar; it never evicts the active generation model.
      modelResidencyManager.register(
        spec,
        () => this.unload(),
      );
      if (npuModel) {
        this.npu = await this.openNpu(npuModel, ctx).catch(async error => {
          // Trying it for the first time: the change fails and says why. Later, the CPU answers instead.
          if (this.pendingModel !== undefined) {
            await ctx.release().catch(() => {});
            modelResidencyManager.release(EMBEDDING_RESIDENT_KEY);
            throw error;
          }
          logger.warn('[Embedding] NPU load failed; using the CPU', error);
          return null;
        });
      }
      return ctx;
    });
    logger.log(`[Embedding] Model loaded successfully${this.npu ? ' on the NPU' : ''}`);
  }

  private async openNpu(model: EmbeddingModelSelection, context: LlamaContext): Promise<NpuSearchModel> {
    const npu = await withTimeout(openOnNpu(this.modelPath(model.id)), {
      ms: EMBEDDING_LOAD_TIMEOUT_MS, message: LOAD_TIMEOUT_MESSAGE,
      onOrphan: orphan => { orphan.close().catch(() => {}); },
    });
    try {
      const { tokens } = await context.tokenize(CHECK_SENTENCE);
      const match = cosine(await npu.embed(tokens), (await context.embedding(CHECK_SENTENCE)).embedding);
      logger.log(`[Embedding] NPU matches the CPU: ${match.toFixed(4)}`);
      if (match < NPU_MIN_MATCH) throw new Error("This phone's AI chip gave wrong results with this search model.");
      return npu;
    } catch (error) {
      await npu.close().catch(() => {});
      throw error;
    }
  }

  /**
   * Fastest settings: embed one fixed sentence on the GPU or the CPU with the active search model,
   * and time it. The vector comes back so the caller can check the GPU agrees with the CPU.
   */
  async measure(place: 'gpu' | 'cpu'): Promise<{ ms: number; vector: number[] } | null> {
    await this.unload();
    const selected = activeEmbeddingModel();
    const modelPath = selected ? this.modelPath(selected.id) : await this.ensureModelCopied();
    return modelResidencyManager.runExclusive('benchmark:embedding', async () => {
      let context: LlamaContext | null = null;
      try {
        context = await withTimeout(
          initLlama({ model: modelPath, embedding: true, n_gpu_layers: place === 'gpu' ? 99 : 0, ...await hardwareService.loadDevices(place === 'gpu' ? 99 : 0), n_ctx: EMBEDDING_CTX_SIZE, n_batch: EMBEDDING_CTX_SIZE, n_threads: 2, use_mlock: false, use_mmap: true } as any),
          { ms: EMBEDDING_LOAD_TIMEOUT_MS, message: 'Embedding benchmark load timed out', onOrphan: orphan => { (orphan as LlamaContext)?.release?.().catch(() => {}); } },
        ) as LlamaContext;
        const started = Date.now();
        const result = await context.embedding(CHECK_SENTENCE);
        return { ms: Date.now() - started, vector: result.embedding };
      } catch (error) {
        logger.warn(`[Embedding] ${place} benchmark failed`, error);
        return null;
      } finally {
        await context?.release().catch(() => {});
      }
    });
  }

  private async ensureModelCopied(): Promise<string> {
    const destPath = `${RNFS.DocumentDirectoryPath}/${EMBEDDING_MODEL_FILENAME}`;
    const exists = await RNFS.exists(destPath);
    if (!exists) {
      if (Platform.OS === 'android') {
        await RNFS.copyFileAssets(`models/${EMBEDDING_MODEL_FILENAME}`, destPath);
      } else {
        const bundlePath = `${RNFS.MainBundlePath}/${EMBEDDING_MODEL_FILENAME}`;
        await RNFS.copyFile(bundlePath, destPath);
      }
      logger.log('[Embedding] Copied embedding model to documents directory');
    }
    return destPath;
  }

  private async embedRemote(remote: { serverId: string; model: string }, texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const server = useRemoteServerStore.getState().getServerById(remote.serverId);
    if (!server) throw new Error('The server with this search model was removed. Choose another search model.');
    const vectors = await remoteMediaRuntime.embed(server, { model: remote.model, inputs: texts }, { signal });
    for (const vector of vectors) {
      if ((this.remote && vector.length !== this.dimension) ||
          !vector.every(value => typeof value === 'number' && Number.isFinite(value)) ||
          !vector.some(value => value !== 0)) {
        throw new Error('The server did not return a valid sentence embedding.');
      }
    }
    return vectors;
  }

  async embed(text: string, signal?: AbortSignal): Promise<number[]> {
    if (this.remote) return (await this.embedRemote(this.remote, [text], signal))[0];
    if (!this.context) throw new Error('Embedding model not loaded. Call load() first.');
    try {
      const result = (await this.embedOnNpu(text)) ?? await besideReplies<any>(() => (this.context as any).embedding(text));
      // [WIRE] embedding dim + a sample (not the whole vector) so fixtures match the real model's dimensionality.
      logger.log(`[WIRE-EMBED] ${JSON.stringify({ dim: result?.embedding?.length, sample: result?.embedding?.slice?.(0, 8) })}`);
      const vector: unknown = result.embedding;
      if (!Array.isArray(vector) || vector.length !== this.dimension ||
          !vector.every(value => typeof value === 'number' && Number.isFinite(value)) ||
          !vector.some(value => value !== 0)) {
        throw new Error('The model did not return a valid sentence embedding.');
      }
      return vector;
    } catch (error: any) {
      const msg = error?.message || String(error) || '';
      logger.error('[Embedding] Native error during embedding:', msg);
      // Attempt recovery by reloading the embedding model
      if (msg.includes('ggml') || msg.includes('abort') || msg.includes('alloc') || msg.includes('OOM')) {
        try {
          await this.unload();
        } catch { /* ignore cleanup errors */ }
        throw new Error(`Embedding failed (native error). Model has been unloaded for safety. (${msg})`);
      }
      throw error;
    }
  }

  /** Null when the model is not on the NPU, or has just stopped working there: the CPU answers. */
  private async embedOnNpu(text: string): Promise<{ embedding: number[] } | null> {
    if (!this.npu || !this.context) return null;
    try {
      const { tokens } = await this.context.tokenize(text);
      return { embedding: await this.npu.embed(tokens) };
    } catch (error) {
      logger.warn('[Embedding] The NPU stopped; using the CPU', error);
      await this.closeNpu();
      return null;
    }
  }

  private async closeNpu(): Promise<void> {
    const npu = this.npu;
    this.npu = null;
    await npu?.close().catch(error => logger.warn('[Embedding] Error closing the NPU model:', error));
  }

  /** Whether vectors come from the NPU: known once loaded, else what the chosen model asks for. */
  usesNpu(): boolean {
    return this.context ? this.npu !== null : isNpuSearchModel(activeEmbeddingModel()?.id);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (this.remote) {
      const remote = this.remote;
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += REMOTE_BATCH) {
        out.push(...(await this.embedRemote(remote, texts.slice(i, i + REMOTE_BATCH))));
      }
      return out;
    }
    const results: number[][] = [];
    for (const text of texts) {
      results.push(await this.embed(text));
    }
    return results;
  }

  async unload(): Promise<void> {
    this.remote = null;
    await this.closeNpu();
    if (this.context) {
      try {
        await this.context.release();
      } catch (e) {
        logger.warn('[Embedding] Error releasing context (bridge may be torn down):', e);
      }
      this.context = null;
      // Stop counting against the RAM budget. Safe to call during eviction: the
      // residency manager's unload runs inside the held lock and release() only
      // mutates the map (it never re-acquires the lock), so there's no deadlock.
      modelResidencyManager.release(EMBEDDING_RESIDENT_KEY);
      logger.log('[Embedding] Model unloaded');
    }
  }

  isLoaded(): boolean {
    return this.context !== null || this.remote !== null;
  }

  getDimension(): number {
    return this.dimension;
  }
}

export const embeddingService = new EmbeddingService();
