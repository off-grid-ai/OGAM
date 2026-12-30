/**
 * speechDevice — the device under the app's speech stack, for tests that run the REAL Kokoro engine.
 *
 * Everything that is ours runs for real: the TTS store, the playback machine, the streaming-speech
 * coordinator, the file player, the engine registry, the Kokoro engine, OGAI-E's SDK under it, the
 * residency manager and the hardware service.
 *
 * Faked, at the device edge only:
 *  - `react-native-audio-api`: the audio output. Each AudioContext keeps its own clock, which moves
 *    only when the test plays time (`output.play(seconds)`) and only while the context is running.
 *    A buffer source ends (fires onEnded) once its audio has played out. Saved files decode to the
 *    duration the test put on the device (`output.files`).
 *  - `react-native-executorch`'s `TextToSpeechModule`: the speech runtime. It records each synthesis
 *    request, and by default answers with one chunk of audio. The test can make the next request
 *    hang (a wedged runtime) or fail, and can hold a model load or fail it.
 *  - ExecuTorch's resource cache (installKokoroResourceBoundary) and RAM (installNativeBoundary).
 *
 * The fakes decide nothing: they produce audio, advance a clock and record what reached them.
 */
import { installNativeBoundary, requireRTL, GB, type NativeBoundary, type RamProfile } from './nativeBoundary';
import { installKokoroResourceBoundary } from './kokoroResourceBoundary';

export const SAMPLE_RATE = 24000;

// ── Audio output (react-native-audio-api) ────────────────────────────────────────────────────────

export interface FakeBufferSource {
  buffer: { duration: number } | null;
  playbackRate: { value: number };
  onEnded: null | (() => void);
  /** The context this source plays on. */
  context: FakeAudioContext;
  /** Offset into the buffer (seconds) it was started at; null until start(). */
  offset: number | null;
  /** Buffer seconds played so far. */
  played: number;
  ended: boolean;
  stopped: boolean;
  connect(): void;
  start(when?: number, offset?: number): void;
  stop(): void;
}

export interface FakeAudioContext {
  sampleRate: number;
  currentTime: number;
  state: 'suspended' | 'running' | 'closed';
  destination: object;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createBuffer(channels: number, length: number, rate: number): { duration: number };
  createBufferSource(): FakeBufferSource;
  decodeAudioData(src: unknown): Promise<{ duration: number; getChannelData: () => Float32Array }>;
}

export interface AudioOutput {
  /** Saved files on the device: path → decoded duration in seconds, or the error decoding raises. */
  files: Map<string, number | Error>;
  contexts: FakeAudioContext[];
  sources: FakeBufferSource[];
  /** Sources started and still sounding (not ended, not stopped, context not closed). */
  sounding(): FakeBufferSource[];
  /** Let `seconds` of wall time pass on every running context. Sources that play out end. */
  play(seconds: number): void;
}

/** Replace the audio output with a clocked fake. Call after installNativeBoundary (fresh graph). */
export function installAudioOutput(): AudioOutput {
  const output: AudioOutput = {
    files: new Map(),
    contexts: [],
    sources: [],
    sounding: () =>
      output.sources.filter(s => s.offset !== null && !s.ended && !s.stopped && s.context.state !== 'closed'),
    play(seconds: number) {
      for (const ctx of output.contexts) {
        if (ctx.state !== 'running') continue;
        ctx.currentTime += seconds;
        // Only what was sounding when the time began: a sentence that starts as another ends has played
        // none of it.
        for (const source of [...output.sources]) {
          if (source.context !== ctx || source.offset === null || source.ended || source.stopped) continue;
          source.played += seconds * source.playbackRate.value;
          const length = (source.buffer?.duration ?? 0) - source.offset;
          if (source.played >= length - 1e-9) {
            source.ended = true;
            source.onEnded?.();
          }
        }
      }
    },
  };

  class AudioContext implements FakeAudioContext {
    sampleRate: number;
    currentTime = 0;
    state: FakeAudioContext['state'] = 'suspended';
    destination = {};
    constructor(opts?: { sampleRate?: number }) {
      this.sampleRate = opts?.sampleRate ?? 44100;
      output.contexts.push(this);
    }
    async resume() { if (this.state !== 'closed') this.state = 'running'; }
    async suspend() { if (this.state === 'running') this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
    createBuffer(_channels: number, length: number, rate: number) {
      return { duration: length / rate, copyToChannel: () => {} };
    }
    createBufferSource(): FakeBufferSource {
      const source: FakeBufferSource = {
        buffer: null,
        playbackRate: { value: 1 },
        onEnded: null,
        context: this,
        offset: null,
        played: 0,
        ended: false,
        stopped: false,
        connect: () => {},
        start(_when = 0, offset = 0) {
          if (source.context.state === 'closed') throw new Error('AudioContext is closed');
          source.offset = offset;
        },
        stop() {
          if (source.stopped || source.ended) return;
          source.stopped = true;
          // Web Audio: a stopped source still reports that it ended.
          source.onEnded?.();
        },
      };
      output.sources.push(source);
      return source;
    }
    async decodeAudioData(src: unknown) {
      const path = String(src).replace(/^file:\/\//, '');
      const file = output.files.get(path);
      if (file instanceof Error) throw file;
      if (file === undefined) throw new Error(`No audio file at ${path}`);
      return { duration: file, getChannelData: () => new Float32Array(16).fill(0.5) };
    }
  }

  require('react-native-audio-api').AudioContext = AudioContext;
  return output;
}

// ── Speech runtime (react-native-executorch TextToSpeechModule) ──────────────────────────────────

/** How the runtime answers one synthesis request. */
export type SpeechReply =
  /** Synthesize this many seconds of audio, as one chunk. */
  | { seconds: number }
  /** The same, once this settles: a phone that makes speech slowly. */
  | { seconds: number; after: Promise<void> }
  /** A wedged runtime: nothing is produced and the request never settles. */
  | 'hang'
  /** The runtime rejects the request. */
  | Error;

export interface SpeechRuntime {
  /** Every synthesis request that reached the runtime, in order. */
  spoken: Array<{ voice: string; text: string }>;
  /** How many times the app told the runtime to stop streaming. */
  stops: number;
  /** Voices the runtime is loaded with right now. */
  loaded(): string[];
  /** Queue how the next requests are answered (default: one second of audio each). */
  reply(...replies: SpeechReply[]): void;
  /** Model loads stay in progress until `finishLoad()`. */
  holdLoad(): void;
  finishLoad(): void;
  /** Model loads fail with this runtime error. */
  failLoad(message: string): void;
}

/**
 * Replace the executorch speech module with a recording runtime. Call after installNativeBoundary. A silent one makes no
 * audio, so a text has been heard as soon as it is made: for tests about what is said, not how it plays.
 */
export function installSpeechRuntime({ silent = false } = {}): SpeechRuntime {
  const replies: SpeechReply[] = [];
  const loaded = new Map<symbol, string>();
  let loadGate: Promise<void> = Promise.resolve();
  let openGate: () => void = () => {};
  let loadError: string | null = null;
  const runtime: SpeechRuntime = {
    spoken: [],
    stops: 0,
    loaded: () => [...loaded.values()],
    reply: (...next) => { replies.push(...next); },
    holdLoad: () => { loadGate = new Promise(resolve => { openGate = resolve; }); },
    finishLoad: () => openGate(),
    failLoad: (message: string) => {
      loadError = message;
      openGate();
    },
  };

  require('react-native-executorch/legacy').TextToSpeechModule = {
    async fromModelName(config: { voiceSource?: string }) {
      const voice = /\/([^/]+)\.[^/.]+$/.exec(String(config.voiceSource))?.[1] ?? String(config.voiceSource);
      await loadGate;
      if (loadError) throw new Error(loadError);
      const id = Symbol(voice);
      loaded.set(id, voice);
      let text = '';
      return {
        streamInsert(more: string) { text += more; },
        async *stream() {
          runtime.spoken.push({ voice, text });
          text = '';
          const answer = replies.shift() ?? (silent ? null : { seconds: 1 });
          if (!answer) return;
          if (answer === 'hang') await new Promise<void>(() => {});
          else if (answer instanceof Error) throw answer;
          else {
            if ('after' in answer) await answer.after;
            yield new Float32Array(Math.round(answer.seconds * SAMPLE_RATE));
          }
        },
        streamStop() { runtime.stops += 1; },
        delete() { loaded.delete(id); },
      };
    },
  };
  return runtime;
}

// ── Launch ───────────────────────────────────────────────────────────────────────────────────────

export interface SpeechLaunchOptions {
  /** RAM the device reports. Default: a 12 GB Android phone with 8 GB free. */
  ram?: RamProfile;
  /** Choose Kokoro (as the voice screens do). Default true; false leaves no active engine. */
  selectEngine?: boolean;
  /** Download Kokoro through the store and wait for the engine to read ready. Default true. */
  download?: boolean;
  /** ExecuTorch cache files from a previous launch (relaunch over the same device). */
  files?: Set<string>;
  /** Keep the app storage a previous launch wrote. Default false (a fresh install). */
  preserveStorage?: boolean;
}

/** Start the speech stack on a fresh module graph. */
export async function launchSpeech(options: SpeechLaunchOptions = {}) {
  const boundary: NativeBoundary = installNativeBoundary({
    ram: options.ram ?? { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB },
  });
  const cache = installKokoroResourceBoundary(options.files);
  const output = installAudioOutput();
  const runtime = installSpeechRuntime();
  const storage = require('@react-native-async-storage/async-storage');
  if (!options.preserveStorage) await storage.removeItem('tts-store');

  const rtl = requireRTL();
  const { useTTSStore } = require('@offgrid/pro/audio/ttsStore') as typeof import('@offgrid/pro/audio/ttsStore');
  const { ttsRegistry } = require('@offgrid/pro/audio/engine') as typeof import('@offgrid/pro/audio/engine');
  const streaming = require('@offgrid/pro/audio/streamingSpeech') as typeof import('@offgrid/pro/audio/streamingSpeech');
  const { modelResidencyManager } = require('@offgrid/core/services/modelResidency') as
    typeof import('@offgrid/core/services/modelResidency');
  const store = () => useTTSStore.getState();

  // The persisted settings are read before anything uses them, as at app start.
  await rtl.act(async () => { await useTTSStore.persist.rehydrate(); });
  const selectEngine = options.selectEngine ?? true;
  const download = selectEngine && (options.download ?? true);
  if (selectEngine) await rtl.act(async () => { await store().setEngine('kokoro'); });
  if (download) await rtl.act(async () => { await store().downloadModels(); });

  if (download) await rtl.waitFor(() => expect(store().isReady).toBe(true));

  /** Let pending promise callbacks and React updates run. */
  const settle = async () => {
    await rtl.act(async () => {
      for (let i = 0; i < 4; i++) await new Promise<void>(resolve => setImmediate(resolve));
    });
  };

  /** Run an app action while the app goes on rendering: a model load can wait for something the test does later. */
  async function run<T>(task: () => Promise<T>): Promise<T> {
    let outcome: { ok: true; value: T } | { ok: false; error: unknown } | undefined;
    await rtl.act(async () => {
      task().then(value => { outcome = { ok: true, value }; }, error => { outcome = { ok: false, error }; });
    });
    await rtl.waitFor(() => expect(outcome).toBeDefined());
    const settled = outcome!;
    if (!settled.ok) throw settled.error;
    return settled.value;
  }

  return {
    boundary,
    cache,
    run,
    output,
    runtime,
    rtl,
    store,
    useTTSStore,
    streaming,
    residency: modelResidencyManager,
    engine: () => ttsRegistry.getActiveEngine(),
    settle,
    /** Play `seconds` of audio, then let the app react to what ended. */
    async play(seconds: number) {
      await rtl.act(async () => { output.play(seconds); });
      await settle();
    },
    /** What the runtime was asked to say, in order. */
    said: () => runtime.spoken.map(request => request.text),
    async close() {
      await rtl.act(async () => { store().stop(); });
    },
  };
}

export type SpeechApp = Awaited<ReturnType<typeof launchSpeech>>;
