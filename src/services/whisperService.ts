/**
 * Speech to text, through OGAI-E's run(). OGAI-E loads the model, picks the chip, listens and transcribes. This service
 * owns what is the app's: the microphone, the selected model's place in memory, the Whisper model that stands in when
 * another one fails, transcription on a server, and what the person is told.
 */
import { Platform, PermissionsAndroid } from 'react-native';
import { activeLocale } from '@offgrid/i18n';
import { load, loadedModel, OgaiError, run, unload, type EngineDevice, type LiveSound, type RunOptions } from '@ogai/react-native';
import logger from '../utils/logger';
import { audioSessionManager } from './audioSessionManager';
import { noteMicPermissionRefused } from './micPermission';
import { audioRecorderService } from './audioRecorderService';
import { discardRecording } from './recordings';
import { cleanTranscription, transcriptionResidentSizeMB } from './whisperModels';
import { modelResidencyManager } from './modelResidency';
import { EMPTY_LIVE_TRANSCRIPT, liveTranscriptText, type LiveTranscript } from '@offgrid/speech';
import * as whisperModelFiles from './whisperModelFiles';
import { WhisperModelDownloads } from './whisperModelDownloads';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { remoteMediaRuntime } from './remoteMediaRuntime';
import { featureUsed, generationStarted } from './analytics/analytics';
import { modelRef } from './analytics/values';
import { fileName } from './analytics/scrub';
import { isQwenAsrModelId, QWEN_ASR_MODEL_ID } from './qwenAsrModel';
import type { BackgroundDownloadInfo } from '../types';
import { isSystemRecognizer, recognitionNotice, SYSTEM_RECOGNIZER_NAME } from './systemRecognizer';

export { WHISPER_MODELS, cleanTranscription } from './whisperModels';

interface TranscriptionResult {
  text: string;
  isCapturing: boolean;
  processTime: number;
  recordingTime: number;
  /** The recording could not be transcribed: no words does not mean nothing was said. */
  failed?: boolean;
}
type TranscriptionCallback = (result: TranscriptionResult) => void;

interface Transcript {
  text: string;
  /** What the person reads when the selected model could not transcribe it. */
  notice?: string;
  failed?: boolean;
}

/** One recording from the microphone. */
interface Session {
  /** The person dropped this recording. */
  readonly drop: AbortController;
  /** Settles when the microphone is open, or could not be opened. */
  readonly started: Promise<void>;
  /** Settles when its words were delivered or dropped. */
  readonly done: Promise<void>;
  capturing: boolean;
  /** Close the microphone. The words follow. */
  finish: () => Promise<void>;
}

type WhisperFile = Awaited<ReturnType<typeof whisperModelFiles.listDownloadedModels>>[number];

/** A recording nothing could transcribe. The message is written for the person who recorded it. */
export class TranscriptionFailure extends Error {}

/** A transcription model, by the path the app knows it by, as OGAI-E takes it. */
function asked(modelPath: string): { model: string; mmproj?: string } {
  if (isSystemRecognizer(modelPath)) return { model: 'system' };
  const qwen = whisperModelFiles.getQwenAsrFilesForPath(modelPath);
  return qwen ? { model: modelPath, mmproj: qwen.mmproj.path } : { model: modelPath };
}

/** What the person calls a model that takes recordings and does not listen live; undefined for Whisper. */
function otherThanWhisper(modelPath: string): string | undefined {
  if (isSystemRecognizer(modelPath)) return SYSTEM_RECOGNIZER_NAME;
  return whisperModelFiles.getQwenAsrFilesForPath(modelPath) ? 'Qwen3-ASR' : undefined;
}

function analyticsFor(modelPath: string) {
  if (isSystemRecognizer(modelPath)) return { model: modelRef(modelPath), engine: 'system', backend: 'cpu' };
  if (whisperModelFiles.getQwenAsrFilesForPath(modelPath))
    return { model: modelRef(QWEN_ASR_MODEL_ID), engine: 'qwen3-asr', backend: Platform.OS === 'ios' ? 'metal' : 'cpu' };
  return { model: modelRef(fileName(modelPath)?.replace(/^ggml-|\.bin$/g, '')), engine: 'whisper', backend: 'cpu' };
}

class WhisperService {
  /** The loaded model, by the path the app knows it by. */
  private modelPath: string | null = null;
  /** The recording whose microphone is open or opening. */
  private session: Session | null = null;
  /** The newest recording, also while its words are worked out. */
  private latest: Session | null = null;
  /** Transcriptions take turns, and a stand-in model that replaces a failed one is part of its recording's turn. */
  private turn: Promise<void> = Promise.resolve();
  /** Settles when the microphone is free. The next recording waits for that, not for the last one's words. */
  private microphone: Promise<void> = Promise.resolve();
  /** The request OGAI-E is working on. An unload waits for it, so nobody loses their words to it. */
  private running: Promise<void> | null = null;
  private releasing: Promise<void> | null = null;
  private remoteTranscription: AbortController | null = null;
  private readonly modelDownloads = new WhisperModelDownloads();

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

  private async inTurn<T>(job: () => Promise<T>): Promise<T> {
    const work = this.turn.then(job);
    this.turn = work.then(() => undefined, () => undefined);
    return work;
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

  /** Refuses a model file that is missing or cut off, and removes it so it can be downloaded again. */
  async validateModelFile(modelPath: string): Promise<void> {
    return whisperModelFiles.validateModelFile(modelPath);
  }

  async loadModel(modelPath: string): Promise<void> {
    if (this.releasing) await this.releasing;
    if (this.isModelLoaded() && this.modelPath === modelPath) return;
    await this.unloadModel();
    const qwen = whisperModelFiles.getQwenAsrFilesForPath(modelPath);
    if (qwen) await whisperModelFiles.validateQwenAsrFiles(qwen);
    else if (!isSystemRecognizer(modelPath)) await this.validateModelFile(modelPath);
    logger.log(`[Whisper] Loading model: ${modelPath}`);
    try {
      const { ran_on: ranOn } = await load({ type: 'stt', ...asked(modelPath) });
      this.modelPath = modelPath;
      logger.log(`[Whisper] Model loaded: ${ranOn.runtime} on ${ranOn.device}`);
    } catch (error) {
      logger.error('[Whisper] Failed to load model:', error);
      this.modelPath = null;
      throw error;
    }
  }

  async unloadModel(): Promise<void> {
    if (!this.releasing && !this.modelPath) return;
    this.releasing ??= this.release().finally(() => {
      this.releasing = null;
    });
    await this.releasing;
  }

  private async release(): Promise<void> {
    // A microphone that is not open yet has recorded nothing. One that is gets its words first.
    if (this.session?.capturing) await this.stopTranscription();
    else this.session?.drop.abort();
    while (this.running) await this.running;
    await this.giveBack();
  }

  private async giveBack(): Promise<void> {
    this.modelPath = null;
    await unload('stt').catch(error => logger.error('[WhisperService] Error releasing the model:', error));
  }

  isModelLoaded(): boolean {
    return this.modelPath !== null && loadedModel('stt') !== undefined;
  }
  getLoadedModelPath(): string | null {
    return this.modelPath;
  }
  /** The chip the loaded model runs on, or null when none is loaded. */
  getDevice(): EngineDevice | null {
    const device = this.modelPath ? loadedModel('stt')?.ran_on.device : undefined;
    return device && device !== 'unknown' ? device : null;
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

  /** One request to OGAI-E, on the loaded model. */
  private async hear(
    audio: string | LiveSound,
    language: string,
    options?: Pick<RunOptions, 'signal' | 'onListening' | 'onTranscript'>,
    modelPath = this.modelPath,
  ): Promise<string> {
    if (!modelPath) throw new Error('No Whisper model loaded');
    const { model, mmproj } = asked(modelPath);
    // The phone's own recognizer must be told a language: it does not detect one.
    const spoken = language === 'auto' && isSystemRecognizer(modelPath) ? activeLocale().code : language;
    const work = run({ type: 'stt', model, input: { audio, language: spoken }, ...(mmproj ? { params: { mmproj } } : {}) }, options);
    const settled: Promise<void> = work.then(() => undefined, () => undefined).then(() => {
      if (this.running === settled) this.running = null;
    });
    this.running = settled;
    const { text, timings, ran_on: ranOn } = await work;
    // Shape only: the transcript is what the person said and never goes in the log.
    logger.log(`[WIRE-STT] ${JSON.stringify({ textLength: text.length, ms: timings.ms, device: ranOn.device })}`);
    return text;
  }

  /**
   * Record and transcribe. Resolves once the microphone is open. Whisper gives words while the person speaks; every
   * model gives the final text after stopTranscription().
   */
  async startRealtimeTranscription(onResult: TranscriptionCallback, options?: { language?: string }): Promise<void> {
    if (!this.modelPath) throw new Error('No Whisper model loaded');
    if (this.session) await this.stopTranscription();
    let opened: () => void = () => {};
    let refused: (error: unknown) => void = () => {};
    let done: () => void = () => {};
    const opening = new Promise<void>((resolve, reject) => {
      opened = resolve;
      refused = reject;
    });
    const session: Session = {
      drop: new AbortController(),
      started: opening.catch(() => undefined),
      done: new Promise(resolve => { done = resolve; }),
      capturing: false,
      finish: async () => undefined,
    };
    this.session = session;
    this.latest = session;
    // eslint-disable-next-line no-void
    void this.record(session, onResult, options?.language || 'en', opened)
      .catch(error => {
        if (this.session === session) this.session = null;
        refused(error);
      })
      .finally(done);
    await opening;
  }

  private async record(session: Session, onResult: TranscriptionCallback, language: string, opened: () => void): Promise<void> {
    const { signal } = session.drop;
    const dropIfAsked = () => {
      if (signal.aborted) throw new Error('The recording was stopped before it started');
    };
    const { modelPath } = this;
    if (!modelPath) throw new Error('No Whisper model loaded');
    const name = otherThanWhisper(modelPath);
    // Its place among the transcriptions, and among the recordings.
    const { turn: earlierWords, microphone: earlierRecording } = this;
    let endTurn: () => void = () => {};
    let freeMicrophone: () => void = () => {};
    const ended = new Promise<void>(resolve => { endTurn = resolve; });
    this.turn = Promise.all([earlierWords, ended]).then(() => undefined);
    this.microphone = new Promise(resolve => { freeMicrophone = resolve; });
    let waiting = true;
    const myTurn = earlierWords.then(() => { waiting = false; });
    const startedTalking = () => {
      session.capturing = true;
      opened();
    };
    featureUsed('voice_input');
    const endAnalytics = generationStarted('stt', analyticsFor(modelPath));
    const from = Date.now();
    let file: string | undefined;
    let recording = false;
    let outcome: Transcript = { text: '' };
    const dropMicrophone = () => {
      if (recording) audioRecorderService.cancelRecording();
      recording = false;
      freeMicrophone();
    };
    try {
      await earlierRecording;
      dropIfAsked();
      if (!(await this.requestPermissions())) {
        // The person's choice, not a failure: no failed generation, no consent prompt.
        endAnalytics('stopped');
        throw new Error('Microphone permission denied');
      }
      dropIfAsked();
      // The recorder owns the microphone. It writes the recording the final words come from, and hands OGAI-E the same
      // sound for the live ones.
      await audioRecorderService.startRecording();
      recording = true;
      dropIfAsked();
      signal.addEventListener('abort', dropMicrophone);
      const wholeRecording = new Promise<string>((resolve, reject) => {
        session.finish = async () => {
          try {
            recording = false;
            file = (await audioRecorderService.stopRecording()).path;
            resolve(file);
          } catch (error) {
            reject(error as Error);
          } finally {
            freeMicrophone();
          }
        };
      });
      wholeRecording.catch(() => undefined);
      this.publishLive(EMPTY_LIVE_TRANSCRIPT);
      // An earlier recording is still being written down: the person talks meanwhile, and the words follow.
      if (waiting) startedTalking();
      await myTurn;
      dropIfAsked();
      const text = await this.hear(
        { listen: onSamples => audioRecorderService.onAudioSamples(onSamples), recording: wholeRecording },
        language,
        {
          signal,
          onListening: startedTalking,
          onTranscript: segments => {
            const live: LiveTranscript = { segments };
            if (session === this.latest) this.publishLive(live);
            onResult({ text: liveTranscriptText(live), isCapturing: true, processTime: 0, recordingTime: Date.now() - from });
          },
        },
        // A stand-in may have replaced the model meanwhile, or the model may have left to make room.
        this.modelPath ?? modelPath,
      );
      outcome = { text };
      endAnalytics('done');
    } catch (error) {
      dropMicrophone();
      if (signal.aborted) {
        endAnalytics('stopped');
        if (!session.capturing) throw error;
      } else if (!session.capturing) {
        logger.error('[WhisperService] Realtime transcription error:', error);
        endAnalytics('failed', { error });
        throw error;
      } else {
        logger.error('[WhisperService] Transcription failed:', error);
        outcome = name && file
          ? await this.standIn(name, error, file, language, () => signal.aborted || session !== this.latest)
          : { text: '', failed: true };
        endAnalytics(name && !outcome.failed ? 'done' : 'failed', { error });
      }
    } finally {
      // Its words are written, or nobody waits for them.
      discardRecording(file).catch(() => {});
      endTurn();
    }
    if (session === this.latest) this.publishLive(EMPTY_LIVE_TRANSCRIPT);
    if (this.session === session) this.session = null;
    if (!signal.aborted) onResult({ text: outcome.text, isCapturing: false, processTime: 0, recordingTime: 0, failed: outcome.failed });
  }

  /** Close the microphone, or stop a transcription on a server. The final words reach the recording's callback. */
  async stopTranscription(): Promise<void> {
    logger.log('[WhisperService] stopTranscription called');
    try {
      if (this.remoteTranscription) {
        this.remoteTranscription.abort();
        this.remoteTranscription = null;
        return;
      }
      const { session } = this;
      // A stop that arrives while the microphone is opening closes that same recording.
      await session?.started;
      if (!session || this.session !== session) return;
      this.session = null;
      await session.finish();
    } finally {
      // Left in recording mode, the phone plays the next spoken reply silently (iOS).
      audioSessionManager.restorePlaybackAfterRecording().catch(() => {});
    }
  }

  /** Drop the newest recording and its words. Settles once nothing runs for it any more. */
  async forceReset(): Promise<void> {
    logger.log('[WhisperService] Force resetting state');
    const session = this.latest;
    this.session = null;
    session?.drop.abort();
    await session?.done;
  }

  isCurrentlyTranscribing(): boolean {
    return this.session !== null;
  }

  /** The words in a recording, from the server the person chose or from the loaded model. */
  async transcribeFile(filePath: string, options?: { language?: string }): Promise<string> {
    const remoteServer = useRemoteServerStore.getState().getActiveRemoteMediaServer('transcription');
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
        if (this.remoteTranscription === controller) this.remoteTranscription = null;
      }
    }
    const language = options?.language || 'en';
    return this.inTurn(async () => {
      const name = this.modelPath && otherThanWhisper(this.modelPath);
      try {
        return await this.hear(filePath, language);
      } catch (error) {
        if (!name) throw error;
        const { text, notice, failed } = await this.standIn(name, error, filePath, language);
        // Nothing came back and nothing could stand in: a failure, not silence.
        if (failed) throw new TranscriptionFailure(notice);
        return text;
      }
    });
  }

  /**
   * The selected model failed on this recording, so a downloaded Whisper model transcribes it. Either way the person is
   * told in one line. `dropped`: the recording was dropped or a newer one started, so it may no longer change the loaded
   * model or tell them anything.
   */
  private async standIn(
    name: string,
    cause: unknown,
    file: string,
    language: string,
    dropped: () => boolean = () => false,
  ): Promise<Transcript> {
    logger.error(`[WhisperService] ${name} transcription failed:`, cause);
    let outcome: Transcript = {
      text: '',
      notice:
        recognitionNotice(cause instanceof OgaiError ? cause.code : undefined, language) ??
        `${name} couldn't transcribe that. Try again, or download a Whisper model.`,
      failed: true,
    };
    try {
      const whisper = await this.whisperFor(language);
      if (whisper && !dropped() && (await this.loadStandIn(whisper, dropped)))
        outcome = {
          text: await this.hear(file, language),
          notice: `${name} couldn't transcribe that, so Whisper did.`,
        };
    } catch (error) {
      logger.error('[WhisperService] Whisper fallback failed:', error);
    }
    if (outcome.notice && !dropped()) this.notify(outcome.notice);
    return outcome;
  }

  /** The smallest downloaded Whisper model that speaks the language. */
  private async whisperFor(language: string): Promise<WhisperFile | undefined> {
    return (await whisperModelFiles.listDownloadedModels())
      .filter(({ modelId }) => !isQwenAsrModelId(modelId) && (language === 'en' || !modelId.endsWith('.en')))
      .sort((a, b) => a.sizeBytes - b.sizeBytes)[0];
  }

  /**
   * Load the stand-in through the memory owner, so it fits, and so the next reply can free it. When it does not fit, the
   * other models make way, as they do for any recording that has to be transcribed.
   */
  private loadStandIn({ modelId, filePath }: WhisperFile, dropped: () => boolean): Promise<boolean> {
    return modelResidencyManager.runExclusive('load:whisper-fallback', async () => {
      if (dropped()) return false;
      const spec = { key: 'whisper', type: 'whisper' as const, sizeMB: transcriptionResidentSizeMB(modelId) };
      const { fits } = await modelResidencyManager.makeRoomFor(spec);
      if (!fits && !(await modelResidencyManager.makeRoomFor(spec, { override: true })).fits) return false;
      if (dropped()) return false;
      // Free the model it stands in for: the two never share memory. The next recording loads it again.
      await this.giveBack();
      modelResidencyManager.release(spec.key);
      if (dropped()) return false;
      await this.loadModel(filePath);
      modelResidencyManager.register(spec, () => this.unloadModel());
      return true;
    });
  }
}

export const whisperService = new WhisperService();
