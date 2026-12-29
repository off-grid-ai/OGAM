import { initWhisper, WhisperContext } from 'whisper.rn';
import { RealtimeTranscriber } from 'whisper.rn/realtime-transcription/RealtimeTranscriber';
import { Platform, PermissionsAndroid } from 'react-native';
import RNFS from 'react-native-fs';
import logger from '../utils/logger';
import { audioSessionManager } from './audioSessionManager';
import { noteMicPermissionRefused } from './micPermission';
import { audioRecorderService } from './audioRecorderService';
import { RecorderAudioStream } from './recorderAudioStream';
import { cleanTranscription, transcriptionResidentSizeMB } from './whisperModels';
import { modelResidencyManager } from './modelResidency';
import {
  EMPTY_LIVE_TRANSCRIPT,
  fromRealtimeSlices,
  liveTranscriptText,
  type LiveTranscript,
} from '@offgrid/speech';
import * as whisperModelFiles from './whisperModelFiles';
import { whisperDecodeOptions } from './whisperDecodeOptions';
import { coreMLEncoderPath, pickWhisperRoute, whisperModelIdFromPath } from './whisperCoreML';
import { RealtimeStartBarrier } from './realtimeStartBarrier';
import { WhisperModelDownloads } from './whisperModelDownloads';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { remoteMediaRuntime } from './remoteMediaRuntime';
import { featureUsed, generationStarted } from './analytics/analytics';
import { modelRef } from './analytics/values';
import { fileName } from './analytics/scrub';
import { QwenAsrEngine } from './qwenAsrEngine';
import { isQwenAsrModelId } from './qwenAsrModel';
import type { BackgroundDownloadInfo } from '../types';
import { isSystemRecognizer, RecognitionError, SystemRecognizer } from './systemRecognizer';

// Re-export the model catalog + transcription normalizer (moved to whisperModels.ts
// to keep this file within the max-lines budget). Behavior-neutral: every existing
// `import { WHISPER_MODELS, cleanTranscription } from './whisperService'` keeps working.
export { WHISPER_MODELS, cleanTranscription } from './whisperModels';

interface TranscriptionResult {
  text: string;
  isCapturing: boolean;
  processTime: number;
  recordingTime: number;
}
type TranscriptionCallback = (result: TranscriptionResult) => void;

/** A recording transcribed by the engine that takes recordings, or by Whisper after it failed. */
interface AsrOutcome {
  text: string;
  /** What the person reads when that engine could not transcribe it. */
  notice?: string;
  failed?: boolean;
}

/** The hold on the native context. Whoever has it may give it up and take it again. */
interface NativeLane {
  leave: () => void;
}

interface AsrJob {
  language?: string;
  lane: NativeLane;
  /** The person dropped this recording or started another: it may no longer change the loaded model or tell them anything. */
  cancelled?: () => boolean;
}

type WhisperFile = Awaited<ReturnType<typeof whisperModelFiles.listDownloadedModels>>[number];

/** A recording nothing could transcribe. The message is written for the person who recorded it. */
export class TranscriptionFailure extends Error {}

class WhisperService {
  private context: WhisperContext | null = null;
  /** The chip the loaded Whisper model's encoder was routed to, for the model it was loaded for. */
  private encoderRoute: { path: string; device: 'ane' | 'metal' } | null = null;
  private currentModelPath: string | null = null;
  private isTranscribing: boolean = false;
  private stopFn: (() => Promise<void>) | null = null;
  /** Counts live sessions, so a finishing session only clears state it still owns. */
  private realtimeSession = 0;
  private readonly realtimeStart = new RealtimeStartBarrier();
  private isReleasingContext: boolean = false;
  private remoteTranscription: AbortController | null = null;
  private contextReleasePromise: Promise<void> = Promise.resolve();
  private transcriptionFullyStopped: Promise<void> = Promise.resolve();
  /**
   * The context runs one native job at a time: a realtime session (with its file fallback), a file
   * transcription, or the release. whisper.rn's own guards check a flag and then act, so overlapping
   * jobs reached the native side together. On iOS a finishing file job cleared the job the live
   * audio callback reads (SIGSEGV in AudioInputCallback); on Android a release freed the weights a
   * running encoder still read (SIGSEGV in wsp_ggml_vec_dot_f16).
   */
  private nativeLane: Promise<void> = Promise.resolve();
  private readonly modelDownloads = new WhisperModelDownloads();
  /** The selected model when it is Qwen3-ASR: a llama.rn context with the audio projector. */
  private readonly asrEngine = new QwenAsrEngine();
  /** The phone's own recognizer, when it is the selected model. */
  private readonly systemEngine = new SystemRecognizer();
  /** A live recording for one of those two; cancel drops its result and ends the session. */
  /** Set while a stand-in Whisper model replaces the engine that failed; settles when it is in place. */
  private handover: Promise<unknown> | null = null;
  private asrSession: { cancel: () => void } | null = null;

  /** The loaded engine that transcribes a finished recording instead of listening live. */
  private recordingEngine(): QwenAsrEngine | SystemRecognizer | null {
    return [this.asrEngine, this.systemEngine].find(engine => engine.isLoaded()) ?? null;
  }

  private readonly noticeListeners = new Set<(notice: string) => void>();

  /** Hear every one-line notice about a transcription (shown in the composer). */
  onNotice(listener: (notice: string) => void): () => void {
    this.noticeListeners.add(listener);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  private notify(notice: string): void {
    this.noticeListeners.forEach(listener => listener(notice));
  }

  private live: LiveTranscript = EMPTY_LIVE_TRANSCRIPT;
  private readonly liveListeners = new Set<(transcript: LiveTranscript) => void>();

  /**
   * Hear the live transcript while the person speaks: settled slices and the newest still a guess.
   * Pushed straight to whoever draws it, so the composer does not re-render for every slice.
   */
  onLiveTranscript(listener: (transcript: LiveTranscript) => void): () => void {
    this.liveListeners.add(listener);
    listener(this.live);
    return () => {
      this.liveListeners.delete(listener);
    };
  }

  private publishLive(transcript: LiveTranscript): void {
    this.live = transcript;
    this.liveListeners.forEach(listener => listener(transcript));
  }

  /** Wait for every earlier native job, then hold the context until the returned leave() is called. */
  private enterNativeLane(): Promise<() => void> {
    const previous = this.nativeLane;
    let leave: () => void = () => {};
    this.nativeLane = new Promise<void>(resolve => {
      leave = resolve;
    });
    return previous.then(() => leave);
  }

  /** The native lane for a recording: also waits while another recording's stand-in model is loading. */
  private async enterTranscriptionLane(): Promise<() => void> {
    for (;;) {
      const leave = await this.enterNativeLane();
      if (!this.handover) return leave;
      leave();
      await this.handover;
    }
  }

  getModelsDir(): string {
    return whisperModelFiles.getModelsDir();
  }
  async ensureModelsDirExists(): Promise<void> {
    return whisperModelFiles.ensureModelsDirExists();
  }
  getModelPath(modelId: string): string {
    return whisperModelFiles.getModelPath(modelId);
  }
  async isModelDownloaded(modelId: string): Promise<boolean> {
    return whisperModelFiles.isModelDownloaded(modelId);
  }

  async downloadModel(
    modelId: string,
    onProgress?: (progress: number) => void,
    underWay?: BackgroundDownloadInfo[],
  ): Promise<string> {
    return this.modelDownloads.downloadModel(modelId, onProgress, underWay);
  }
  /** List every downloaded ggml whisper model on disk (for the Download Manager). */
  async listDownloadedModels(): Promise<
    Array<{
      modelId: string;
      fileName: string;
      sizeBytes: number;
      filePath: string;
    }>
  > {
    return this.modelDownloads.listDownloadedModels();
  }

  async deleteModel(modelId: string): Promise<void> {
    return this.modelDownloads.deleteModel(modelId);
  }

  /**
   * Validate that a whisper model file exists and has a reasonable size
   * before passing it to the native layer. The native initWithModelPath
   * calls abort() on invalid files, which kills the process without
   * giving JS a chance to handle the error.
   */
  async validateModelFile(modelPath: string): Promise<void> {
    return whisperModelFiles.validateModelFile(modelPath);
  }

  async loadModel(modelPath: string): Promise<void> {
    if (isSystemRecognizer(modelPath)) {
      await this.loadSystemRecognizer(modelPath);
      return;
    }
    const asrFiles = whisperModelFiles.getQwenAsrFilesForPath(modelPath);
    if (asrFiles) {
      await this.loadAsrModel(modelPath, asrFiles);
      return;
    }
    if (this.recordingEngine()) await this.unloadModel();
    if (this.context && this.currentModelPath !== modelPath)
      await this.unloadModel();
    if (this.context && this.currentModelPath === modelPath) return;
    if (this.isReleasingContext) {
      logger.log(
        '[WhisperService] Waiting for context release to finish before loading',
      );
      await this.contextReleasePromise;
    }

    // Validate model file before passing to native layer.
    // Native initWithModelPath calls abort() on invalid files, crashing the app.
    await this.validateModelFile(modelPath);

    logger.log(`[Whisper] Loading model: ${modelPath}`);
    try {
      const route = await this.whisperRoute(modelPath);
      logger.log(`[Whisper] encoder route: ${route.reason}`);
      this.context = await initWhisper({ filePath: modelPath, ...route.options });
      this.currentModelPath = modelPath;
      this.encoderRoute = route.route === 'default' ? null : { path: modelPath, device: route.route };
      logger.log('[Whisper] Model loaded successfully');
    } catch (error) {
      logger.error('[Whisper] Failed to load model:', error);
      this.context = null;
      this.currentModelPath = null;
      throw error;
    }
  }

  /** Which chip runs the encoder: the ANE only for a model measured faster there, with its encoder on disk. */
  private async whisperRoute(modelPath: string) {
    const encoder = Platform.OS === 'ios' ? coreMLEncoderPath(modelPath) : null;
    const encoderPresent = encoder ? await RNFS.exists(encoder).catch(() => false) : false;
    return pickWhisperRoute({ platform: Platform.OS, modelId: whisperModelIdFromPath(modelPath), encoderPresent });
  }

  private async loadSystemRecognizer(modelPath: string): Promise<void> {
    if (this.systemEngine.isLoaded()) return;
    await this.unloadModel();
    if (this.isReleasingContext) await this.contextReleasePromise;
    await this.systemEngine.load();
    this.currentModelPath = modelPath;
  }

  /** Load the selected Qwen3-ASR model in place of any Whisper context. */
  private async loadAsrModel(
    modelPath: string,
    files: NonNullable<ReturnType<typeof whisperModelFiles.getQwenAsrFilesForPath>>,
  ): Promise<void> {
    if (this.asrEngine.isLoaded() && this.currentModelPath === modelPath) return;
    if (this.context || this.recordingEngine()) await this.unloadModel();
    if (this.isReleasingContext) await this.contextReleasePromise;
    await whisperModelFiles.validateQwenAsrFiles(files);
    try {
      await this.asrEngine.load(files);
      this.currentModelPath = modelPath;
      logger.log('[Whisper] Qwen3-ASR model loaded');
    } catch (error) {
      logger.error('[Whisper] Failed to load Qwen3-ASR model:', error);
      this.currentModelPath = null;
      throw error;
    }
  }

  async unloadModel(): Promise<void> {
    if (!this.context && !this.recordingEngine()) return;
    // Stop active transcription to prevent SIGSEGV on freed context
    if (this.isTranscribing || this.stopFn) {
      logger.log(
        '[WhisperService] Stopping active transcription before unloading model',
      );
      await this.stopTranscription();
      await this.transcriptionFullyStopped;
    }
    if (this.isReleasingContext) {
      logger.log(
        '[WhisperService] Context release already in progress, skipping',
      );
      return;
    }
    this.isReleasingContext = true;
    this.contextReleasePromise = (async () => {
      const leave = await this.enterNativeLane();
      try {
        await this.context?.release();
        await this.recordingEngine()?.release();
      } catch (error) {
        logger.error('[WhisperService] Error releasing context:', error);
      } finally {
        this.context = null;
        this.currentModelPath = null;
        this.isReleasingContext = false;
        leave();
      }
    })();
    await this.contextReleasePromise;
  }
  isModelLoaded(): boolean {
    return this.context !== null || this.recordingEngine() !== null;
  }
  getLoadedModelPath(): string | null {
    return this.currentModelPath;
  }
  /** The chip the loaded Whisper model's encoder runs on (iOS), or null where no route was picked. */
  getEncoderDevice(): 'ane' | 'metal' | null {
    const route = this.encoderRoute;
    return route && this.context && route.path === this.currentModelPath ? route.device : null;
  }

  async requestPermissions(): Promise<boolean> {
    if (Platform.OS === 'android') {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          {
            title: 'Microphone Permission',
            message:
              'This app needs access to your microphone for voice input.',
            buttonPositive: 'OK',
            buttonNegative: 'Cancel',
          },
        );
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) noteMicPermissionRefused();
        return granted === PermissionsAndroid.RESULTS.GRANTED;
      } catch (error) {
        logger.error('[Whisper] Failed to request permission:', error);
        return false;
      }
    }
    if (Platform.OS === 'ios') {
      // Route iOS session setup through audioSessionManager — the SINGLE owner of
      // the AVAudioSession — instead of calling AudioSessionIos directly. The old
      // direct path set the category/active flag without updating the manager's
      // `mode`, so a later TTS ensurePlayback() saw a stale mode and could pick the
      // wrong session (silent TTS after realtime STT). ensureRecordingPermission
      // applies the playAndRecord session (which also triggers the mic prompt) AND
      // updates `mode`, returning false if activation threw (permission denied).
      return audioSessionManager.ensureRecordingPermission();
    }
    return true;
  }

  async startRealtimeTranscription(
    onResult: TranscriptionCallback,
    options?: {
      language?: string;
      maxLen?: number;
    },
  ): Promise<void> {
    const language = options?.language || 'en';
    logger.log(`[WhisperService] start (context=${!!this.context})`);
    logger.log('[WhisperService] isTranscribing:', this.isTranscribing);

    const recordingEngine = this.recordingEngine();
    if (recordingEngine) {
      await this.startAsrSession(recordingEngine, onResult, language);
      return;
    }

    if (!this.context) {
      throw new Error('No Whisper model loaded');
    }

    // If already transcribing, force stop before starting new
    if (this.isTranscribing || this.stopFn) {
      logger.log(
        '[WhisperService] Stopping previous transcription before starting new one',
      );
      await this.stopTranscription();
      // Small delay to ensure cleanup
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }

    this.realtimeStart.begin();
    this.isTranscribing = true;
    const session = ++this.realtimeSession;
    featureUsed('voice_input');
    const endAnalytics = generationStarted('stt', {
      model: modelRef(fileName(this.currentModelPath)?.replace(/^ggml-|\.bin$/g, '')),
      engine: 'whisper',
      backend: 'cpu',
    });

    // Create a promise that resolves when the native side fully finishes. The session holds the
    // native lane until then, so a file job or a release never overlaps live capture.
    let resolveTranscriptionStopped: () => void = () => {};
    this.transcriptionFullyStopped = new Promise<void>(resolve => {
      resolveTranscriptionStopped = resolve;
    });
    const sessionStopped = this.transcriptionFullyStopped;
    const leaveLane = await this.enterNativeLane();
    // eslint-disable-next-line no-void
    void sessionStopped.then(leaveLane);

    let recordedFile = false;
    try {
      logger.log('[WhisperService] Requesting permissions...');
      const hasPermission = await this.requestPermissions();
      logger.log('[WhisperService] Permission granted:', hasPermission);

      if (!hasPermission) {
        // The person's choice, not a failure: no failed generation, no consent prompt.
        endAnalytics('stopped');
        throw new Error('Microphone permission denied');
      }

      // The recorder owns the microphone. It writes the recording the final transcript comes from,
      // and it feeds whisper.rn's realtime transcriber the same buffers for the live preview.
      await audioRecorderService.startRecording();
      recordedFile = true;

      // Guard: context could have been released during the async permission check
      if (!this.context) {
        throw new Error(
          'Whisper context was released before transcription could start',
        );
      }

      // The live preview, slice by slice. whisper.rn transcribes the speech in slices and re-sends a
      // slice as it grows; @offgrid/speech turns that into one transcript (earlier slices settled,
      // the newest a guess) so the phone and the desktop show and keep words the same way.
      const slices = new Map<number, string>();
      const preview = () => liveTranscriptText(fromRealtimeSlices(slices));
      this.publishLive(EMPTY_LIVE_TRANSCRIPT);

      // The final transcript comes from the recording. The realtime transcriber drops the slice
      // still decoding when it stops, so the preview can miss the last words; the file pass hears
      // all of them. The preview stands in only when the file pass fails or hears nothing.
      const resolveFinalText = async (realtimeText: string): Promise<string> => {
        try {
          const { path } = await audioRecorderService.stopRecording();
          // This session already holds the native lane; the file pass runs inside it.
          const fileText = await this.transcribeLocalFile(path, { language });
          logger.log(`[WhisperService] File transcript: ${fileText.length}ch`);
          return fileText || cleanTranscription(realtimeText);
        } catch (fileErr) {
          logger.error('[WhisperService] File transcription failed:', fileErr);
          return cleanTranscription(realtimeText);
        }
      };

      logger.log('[WhisperService] Starting realtime transcriber...');
      const transcriber = new RealtimeTranscriber(
        { whisperContext: this.context, audioStream: new RecorderAudioStream() },
        {
          audioSliceSec: 30,
          transcribeOptions: {
            ...whisperDecodeOptions(language),
            maxLen: options?.maxLen || 0, // 0 = no limit
          },
        },
        {
          onTranscribe: evt => {
            if (evt.type !== 'transcribe' || !evt.data) return;
            slices.set(evt.sliceIndex, evt.data.result ?? '');
            // Shape only: the transcript is what the person said and never goes in the log.
            logger.log(`[WIRE-STT-REALTIME] ${JSON.stringify({ sliceIndex: evt.sliceIndex, textLength: evt.data.result?.length ?? 0, processTime: evt.processTime, recordingTime: evt.recordingTime })}`);
            const live = fromRealtimeSlices(slices);
            if (session === this.realtimeSession) this.publishLive(live);
            onResult({
              text: liveTranscriptText(live),
              isCapturing: true,
              processTime: evt.processTime || 0,
              recordingTime: evt.recordingTime || 0,
            });
          },
          onError: message => logger.error('[WhisperService] Realtime transcriber:', message),
        },
      );
      await transcriber.start();
      logger.log('[WhisperService] Realtime transcriber started');

      this.stopFn = async () => {
        // A transcriber that fails to stop or release must not cost the person their words: the
        // final transcript comes from the recording either way.
        await transcriber.stop().catch(err => logger.error('[WhisperService] Realtime stop failed:', err));
        await transcriber.release().catch(err => logger.error('[WhisperService] Realtime release failed:', err));
        logger.log('[WhisperService] Recording finished');
        // The final transcript outlives stop(): callers wait on transcriptionFullyStopped for it.
        // eslint-disable-next-line no-void
        void resolveFinalText(preview()).then(finalText => {
          endAnalytics('done');
          // The words now live in the composer or the message.
          if (session === this.realtimeSession) this.publishLive(EMPTY_LIVE_TRANSCRIPT);
          onResult({
            text: finalText,
            isCapturing: false,
            processTime: 0,
            recordingTime: 0,
          });
          // A newer session may already be waiting for the lane: its state is not ours to clear.
          if (session === this.realtimeSession) {
            this.isTranscribing = false;
            this.stopFn = null;
          }
          // Signal that native processing is complete - safe to release context
          resolveTranscriptionStopped();
        });
      };
      // The stop handle now exists. A stop that arrived during startup can continue and close this
      // exact session.
      this.realtimeStart.settle();
    } catch (error) {
      this.realtimeStart.settle();
      if (recordedFile) audioRecorderService.cancelRecording();
      logger.error('[WhisperService] Realtime transcription error:', error);
      endAnalytics('failed', { error });
      this.isTranscribing = false;
      this.stopFn = null;
      resolveTranscriptionStopped();
      throw error;
    }
  }

  async stopTranscription(): Promise<void> {
    logger.log('[WhisperService] stopTranscription called');
    const remoteTranscription = this.remoteTranscription;
    const stoppedRemote = !!remoteTranscription;
    if (remoteTranscription) {
      remoteTranscription.abort();
      this.remoteTranscription = null;
    }
    try {
      if (!stoppedRemote && !this.stopFn) {
        logger.log('[WhisperService] Stop is waiting for realtime startup');
        await this.realtimeStart.wait();
      }
      // Grab and clear stopFn atomically to prevent double-stop race conditions.
      // Two concurrent callers (e.g. trailing audio timeout + clearResult) could
      // both see stopFn as non-null and call it twice, causing SIGSEGV in
      // finishRealtimeTranscribeJob on the native side.
      const fn = stoppedRemote ? null : this.stopFn;
      this.stopFn = null;
      if (fn) {
        // Guard: only call stop if context still exists
        // Calling stop on a freed context causes SIGSEGV
        if (this.context || this.asrSession) {
          await fn();
        } else {
          logger.log(
            '[WhisperService] Context already released, skipping stopFn call',
          );
        }
      }
    } catch (error) {
      logger.error('[WhisperService] Error stopping transcription:', error);
    } finally {
      this.isTranscribing = false;
      // Hand the audio session back to the single owner. Realtime STT set mode='record'
      // via ensureRecordingPermission on start; left there, the next TTS ensurePlayback()
      // early-returns and playback is silent after dictation. restorePlaybackAfterRecording resets mode + re-asserts playback
      // (iOS only; Android is a no-op). Best-effort — never throw into the stop path.
      audioSessionManager.restorePlaybackAfterRecording().catch(() => {});
    }
  }

  /** Force reset state — also calls native stop to prevent SIGSEGV from orphaned jobs. */
  async forceReset(): Promise<void> {
    logger.log('[WhisperService] Force resetting state');
    await this.realtimeStart.wait();
    // Atomic grab-and-clear to match stopTranscription's pattern and prevent double-stop
    const fn = this.stopFn;
    this.stopFn = null;
    if (this.asrSession) {
      // A recording session holds only the recorder: drop it, and drop any result still coming.
      this.asrSession.cancel();
      return;
    }
    const activeTranscriptionStopped = this.transcriptionFullyStopped;
    const nativeStop =
      fn && this.context
        ? Promise.resolve()
            .then(fn)
            .catch(e =>
              logger.error(
                '[WhisperService] Error calling stopFn during forceReset:',
                e,
              ),
            )
        : Promise.resolve();
    // Keep both parts of realtime teardown behind one barrier. Native stop can emit
    // the final event, whose empty-result fallback still transcribes the recorded
    // file. Do not release or reuse the Whisper context until both have finished.
    this.transcriptionFullyStopped =
      fn && this.context
        ? Promise.all([nativeStop, activeTranscriptionStopped]).then(
            () => undefined,
          )
        : nativeStop;
    // Discard the parallel fallback recording (B26/B28) if one is mid-flight — a cancelled/aborted
    // realtime session must not leave the file recorder capturing (B11-class leak).
    if (audioRecorderService.isCurrentlyRecording())
      audioRecorderService.cancelRecording();
    this.isTranscribing = false;
    await this.transcriptionFullyStopped;
  }

  isCurrentlyTranscribing(): boolean {
    return this.isTranscribing;
  }

  // Transcribe a single audio file
  async transcribeFile(
    filePath: string,
    options?: {
      language?: string;
      onProgress?: (progress: number) => void;
    },
  ): Promise<string> {
    const remoteServer = useRemoteServerStore
      .getState()
      .getActiveRemoteMediaServer('transcription');
    if (remoteServer?.mediaModels?.transcription) {
      const controller = new AbortController();
      this.remoteTranscription = controller;
      try {
        return cleanTranscription(
          await remoteMediaRuntime.transcribe(
            remoteServer,
            { fileUri: filePath, language: options?.language },
            { signal: controller.signal },
          ),
        );
      } finally {
        if (this.remoteTranscription === controller)
          this.remoteTranscription = null;
      }
    }
    const lane = { leave: await this.enterTranscriptionLane() };
    try {
      return await this.transcribeLocalFile(filePath, options, lane);
    } finally {
      lane.leave();
    }
  }

  /** The native file transcription. The caller must hold the native lane. */
  private async transcribeLocalFile(
    filePath: string,
    options?: {
      language?: string;
      onProgress?: (progress: number) => void;
    },
    lane?: NativeLane,
  ): Promise<string> {
    const engine = this.recordingEngine();
    if (engine && lane) {
      const { text, notice, failed } = await this.transcribeWithAsr(engine, filePath, {
        language: options?.language,
        lane,
      });
      // Nothing came back and nothing could stand in: a failure, not silence.
      if (failed) throw new TranscriptionFailure(notice);
      return text;
    }
    if (!this.context) {
      throw new Error('No Whisper model loaded');
    }

    const language = options?.language || 'en';
    logger.log(
      `[WhisperService] Transcribing file with language=${language} model=${
        this.currentModelPath ?? 'unknown'
      }`,
    );
    const { promise } = this.context.transcribe(filePath, {
      ...whisperDecodeOptions(language),
      onProgress: options?.onProgress,
    });

    const __res = await promise;
    // Shape only: the transcript is what the person said and never goes in the log.
    logger.log(`[WIRE-STT] ${JSON.stringify({ textLength: __res?.result?.length ?? 0 })}`);
    const { result } = __res;
    return cleanTranscription(result);
  }

  /**
   * These engines have no live stream: record the utterance to a file, and on stop transcribe that file
   * and deliver it as the session's one final result.
   */
  private async startAsrSession(
    engine: QwenAsrEngine | SystemRecognizer,
    onResult: TranscriptionCallback,
    language: string,
  ): Promise<void> {
    if (this.isTranscribing || this.stopFn) await this.stopTranscription();
    this.realtimeStart.begin();
    this.isTranscribing = true;
    const session = ++this.realtimeSession;
    featureUsed('voice_input');
    const endAnalytics = generationStarted('stt', {
      ...engine.analytics,
      model: modelRef(engine.analytics.model),
    });
    let resolveStopped: () => void = () => {};
    this.transcriptionFullyStopped = new Promise<void>(resolve => {
      resolveStopped = resolve;
    });
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      // A newer session may already be recording: its state is not ours to clear.
      if (session === this.realtimeSession) {
        this.isTranscribing = false;
        this.stopFn = null;
        this.asrSession = null;
      }
      resolveStopped();
    };
    const deliver = (outcome: AsrOutcome) => {
      if (ended) return;
      onResult({ text: outcome.text, isCapturing: false, processTime: 0, recordingTime: 0 });
      end();
    };
    try {
      if (!(await this.requestPermissions())) {
        endAnalytics('stopped');
        throw new Error('Microphone permission denied');
      }
      await audioRecorderService.startRecording();
      this.asrSession = {
        cancel: () => {
          if (audioRecorderService.isCurrentlyRecording()) audioRecorderService.cancelRecording();
          endAnalytics('stopped');
          end();
        },
      };
      this.stopFn = async () => {
        try {
          const { path } = await audioRecorderService.stopRecording();
          // The transcription outlives stop(), as whisper.rn's final event does.
          // eslint-disable-next-line no-void
          void this.enterTranscriptionLane().then(async leave => {
            const lane = { leave };
            try {
              const outcome = await this.transcribeWithAsr(engine, path, {
                language, lane, cancelled: () => ended || session !== this.realtimeSession,
              });
              endAnalytics(outcome.failed ? 'failed' : 'done');
              deliver(outcome);
            } catch (error) {
              logger.error(`[WhisperService] ${engine.name} transcription did not finish:`, error);
              endAnalytics('failed', { error });
              deliver({ text: '' });
            } finally {
              lane.leave();
            }
          });
        } catch (error) {
          logger.error(`[WhisperService] ${engine.name} recording failed to stop:`, error);
          endAnalytics('failed', { error });
          deliver({ text: '' });
        }
      };
      this.realtimeStart.settle();
    } catch (error) {
      this.realtimeStart.settle();
      endAnalytics('failed', { error });
      end();
      throw error;
    }
  }

  /**
   * Transcribe a recording with the selected engine. When it fails, a downloaded Whisper model
   * transcribes it instead. Either way the person is told in one line. The caller holds the native lane.
   */
  private async transcribeWithAsr(
    engine: QwenAsrEngine | SystemRecognizer,
    filePath: string,
    job: AsrJob,
  ): Promise<AsrOutcome> {
    const outcome = await this.transcribeWithAsrOrWhisper(engine, filePath, job);
    if (outcome.notice && !job.cancelled?.()) this.notify(outcome.notice);
    return outcome;
  }

  private async transcribeWithAsrOrWhisper(
    engine: QwenAsrEngine | SystemRecognizer,
    filePath: string,
    { language, lane, cancelled }: AsrJob,
  ): Promise<AsrOutcome> {
    let failed: AsrOutcome = {
      text: '',
      notice: `${engine.name} couldn't transcribe that. Try again, or download a Whisper model.`,
      failed: true,
    };
    try {
      return { text: cleanTranscription(await engine.transcribe(filePath, language)) };
    } catch (error) {
      logger.error(`[WhisperService] ${engine.name} transcription failed:`, error);
      if (error instanceof RecognitionError && error.notice) failed = { ...failed, notice: error.notice };
    }
    const fallback = await this.whisperFallback(language);
    // Cancelled: the loaded model is the next recording's now.
    if (!fallback || cancelled?.()) return failed;
    try {
      // The memory lock is never waited for from inside the native lane: a holder may be unloading,
      // which waits for the lane. Recordings behind this one wait for the handover instead.
      const loading = this.loadFallback(engine, fallback, cancelled);
      const settled = loading.catch(() => undefined);
      this.handover = settled;
      lane.leave();
      await settled;
      lane.leave = await this.enterNativeLane();
      this.handover = null;
      const loaded = await loading;
      if (!loaded || cancelled?.()) return failed;
      return {
        text: await this.transcribeLocalFile(filePath, { language }),
        notice: `${engine.name} couldn't transcribe that, so Whisper did.`,
      };
    } catch (error) {
      logger.error('[WhisperService] Whisper fallback failed:', error);
      return failed;
    }
  }

  /** The smallest downloaded Whisper model that speaks the language, for when the selected engine fails. */
  private async whisperFallback(language?: string): Promise<WhisperFile | null> {
    const whisper = (await whisperModelFiles.listDownloadedModels())
      .filter(model => !isQwenAsrModelId(model.modelId))
      .filter(model => language === 'en' || !model.modelId.endsWith('.en'))
      .sort((a, b) => a.sizeBytes - b.sizeBytes);
    return whisper[0] ?? null;
  }

  /**
   * Load the stand-in through the memory owner, so it fits, and so the next reply can free it. When it
   * does not fit, the other models make way, as they do for any recording that has to be transcribed.
   */
  private loadFallback(
    engine: QwenAsrEngine | SystemRecognizer,
    { modelId, filePath }: WhisperFile,
    cancelled?: () => boolean,
  ): Promise<boolean> {
    return modelResidencyManager.runExclusive('load:whisper-fallback', async () => {
      if (cancelled?.()) return false;
      const spec = { key: 'whisper', type: 'whisper' as const, sizeMB: transcriptionResidentSizeMB(modelId) };
      const { fits } = await modelResidencyManager.makeRoomFor(spec);
      if (!fits && !(await modelResidencyManager.makeRoomFor(spec, { override: true })).fits) return false;
      if (cancelled?.()) return false;
      // Free the engine it stands in for: the two never share memory. The next turn loads it again.
      await engine.release();
      this.currentModelPath = null;
      modelResidencyManager.release(spec.key);
      if (cancelled?.()) return false;
      await this.loadModel(filePath);
      modelResidencyManager.register(spec, () => this.unloadModel());
      return true;
    });
  }
}

export const whisperService = new WhisperService();
