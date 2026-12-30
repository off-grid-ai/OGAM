/**
 * Jest Setup File
 *
 * Configures global mocks and test utilities for the Off Grid test suite.
 * This file runs after the test framework is installed in the environment.
 */

// Import extended matchers - path varies by version
// v12.4+ has built-in matchers, earlier versions use separate import
try {
  require('@testing-library/react-native/extend-expect');
} catch {
  // Built-in matchers in v12.4+, or no matchers needed for basic tests
}

// Raise RNTL's async-util timeout (waitFor/findBy) from the 1s default to 5s. Under heavy
// parallelism (the pre-push --findRelatedTests run fans hundreds of Message-importing
// suites across all workers), the 1s default starves — a genuinely-passing waitFor poll
// doesn't get scheduled in time and flakes. 5s is load-tolerant yet well under the 10s
// jest testTimeout, so passing tests stay fast and only starved ones get grace. Removes a
// whole class of load-dependent flakiness without changing any assertion.
try {
  require('@testing-library/react-native').configure({ asyncUtilTimeout: 5000 });
} catch {
  // RNTL not present in a given suite's module graph — nothing to configure.
}

// React reports an uncaught render error through window.ErrorEvent + window.dispatchEvent when both
// look present. The RN preset makes `window` the Node global, and Node 26 added a global ErrorEvent
// but no global dispatchEvent, so React threw "window.dispatchEvent is not a function" and hid the
// real error. Without ErrorEvent, React takes its Node path (process 'uncaughtException'), which Jest
// reports as the real error on the test that caused it, as it did before Node 26.
{
  const w = (globalThis as { window?: { ErrorEvent?: unknown; dispatchEvent?: unknown } }).window;
  if (w && typeof w.ErrorEvent === 'function' && typeof w.dispatchEvent !== 'function') {
    delete (w as { ErrorEvent?: unknown }).ErrorEvent;
    if (w !== globalThis) delete (globalThis as { ErrorEvent?: unknown }).ErrorEvent;
  }
}

const shouldPrintJestConsole = process.env.DEBUG_JEST_CONSOLE === '1';

// Rendered screens can start provider refreshes during teardown. Keep Jest from
// opening real network sockets when a test has not installed its own boundary fake.
// Tests that exercise a remote service replace fetch at this same external boundary.
// The one exception: UPDATE_HF_FIXTURES=1 refreshes the cached real Hugging Face data, which needs
// the real network; every normal run stays offline.
if (process.env.UPDATE_HF_FIXTURES !== '1') globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
  throw new TypeError(`Network access is disabled in Jest: ${url}`);
}) as typeof globalThis.fetch;

// react-native-keyboard-controller ships a jest mock; without it, any test that
// renders App or ChatScreen pulls in its native module and crashes.
jest.mock('react-native-keyboard-controller', () =>
  require('react-native-keyboard-controller/jest'),
);

// The WebView is a device boundary: Notes' editor page runs in it. Any test that loads Pro (the
// licensed app harness) imports the Notes screens, and the real module reaches for its native half.
// Behind it, the real editor page runs in jsdom, as the Notes tests use it.
jest.mock('react-native-webview', () => require('./__tests__/harness/noteWebView').webViewModule());

// react-native-edge-to-edge drives the system bars natively; stub its components
// so tests rendering App don't reach the native module.
jest.mock('react-native-edge-to-edge', () => ({
  SystemBars: () => null,
  StatusBar: () => null,
  NavigationBar: () => null,
}));

// react-native-vision-camera is a native module (NitroModules); stub it so the
// QR scanner (mesh Scan-to-pair) can render in jest without the native view.
jest.mock('react-native-vision-camera', () => ({
  Camera: () => null,
  useCameraDevice: jest.fn(() => undefined),
  useCameraPermission: jest.fn(() => ({
    hasPermission: false,
    requestPermission: jest.fn(),
  })),
  useCodeScanner: jest.fn((config: unknown) => config),
}));

// ============================================================================
// AsyncStorage Mock
// ============================================================================
const mockStorage: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn((key: string, value: string) => {
    mockStorage[key] = value;
    return Promise.resolve();
  }),
  getItem: jest.fn((key: string) => {
    return Promise.resolve(mockStorage[key] || null);
  }),
  removeItem: jest.fn((key: string) => {
    delete mockStorage[key];
    return Promise.resolve();
  }),
  multiSet: jest.fn((pairs: [string, string][]) => {
    pairs.forEach(([key, value]) => {
      mockStorage[key] = value;
    });
    return Promise.resolve();
  }),
  multiGet: jest.fn((keys: string[]) => {
    return Promise.resolve(keys.map(key => [key, mockStorage[key] || null]));
  }),
  multiRemove: jest.fn((keys: string[]) => {
    keys.forEach(key => delete mockStorage[key]);
    return Promise.resolve();
  }),
  clear: jest.fn(() => {
    Object.keys(mockStorage).forEach(key => delete mockStorage[key]);
    return Promise.resolve();
  }),
  getAllKeys: jest.fn(() => {
    return Promise.resolve(Object.keys(mockStorage));
  }),
}));

// Helper to clear storage between tests
export const clearMockStorage = () => {
  Object.keys(mockStorage).forEach(key => delete mockStorage[key]);
};

// ============================================================================
// React Native Mocks - Partial mocks to avoid full module loading issues
// ============================================================================
// Note: We don't mock the entire 'react-native' module as it causes issues
// with internal RN module loading (DevMenu, TurboModules, etc.)
// Instead, we mock specific native modules that need it.

// ============================================================================
// Navigation Mocks
// ============================================================================
jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: jest.fn(),
      goBack: jest.fn(),
      setOptions: jest.fn(),
      addListener: jest.fn(() => jest.fn()),
    }),
    useRoute: () => ({
      params: {},
    }),
    useFocusEffect: jest.fn(),
    useIsFocused: () => true,
  };
});

// ============================================================================
// Native Module Mocks
// ============================================================================

// The llama.cpp engine, faked once for the app and for OGAI-E's SDK, which runs for real above it (not a virtual mock:
// the SDK asks for it as @ogai/llama.rn, and both names must reach this one file).
jest.mock('llama.rn', () => ({
  initLlama: jest.fn(() => Promise.resolve({
    id: 'test-context-id',
    gpu: false,
    reasonNoGPU: 'Test environment',
    model: {
      nParams: 4_000_000_000,
    },
    release: jest.fn(() => Promise.resolve()),
    completion: jest.fn(() => Promise.resolve({
      text: 'Test completion response',
      tokens_predicted: 10,
      tokens_evaluated: 5,
      timings: {
        predicted_per_token_ms: 50,
        predicted_per_second: 20,
      },
    })),
    initMultimodal: jest.fn(() => Promise.resolve(true)),
    getMultimodalSupport: jest.fn(() => Promise.resolve({ vision: false, audio: false })),
    embedding: jest.fn((text: string) => Promise.resolve({
      embedding: new Array(384).fill(0).map((_, i) => Math.sin(i + text.length * 0.1)),
    })),
  })),
  // GGUF header read (no model load). Per-test control: the MTP probe reads what a model declares
  // about itself, so a test serves real metadata rather than a hand-authored guess.
  loadLlamaModelInfo: jest.fn(() => Promise.resolve({})),
  getBackendDevicesInfo: jest.fn(async () => [{ deviceName: 'GPUOpenCL', type: 'gpu' }, { deviceName: 'CPU', type: 'cpu' }]),
  releaseContext: jest.fn(() => Promise.resolve()),
  completion: jest.fn(() => Promise.resolve({
    text: 'Test completion response',
    tokens_predicted: 10,
    tokens_evaluated: 5,
    timings: {
      predicted_per_token_ms: 50,
      predicted_per_second: 20,
    },
  })),
  stopCompletion: jest.fn(() => Promise.resolve()),
  tokenize: jest.fn(() => Promise.resolve({ tokens: [1, 2, 3] })),
  detokenize: jest.fn(() => Promise.resolve({ text: 'detokenized' })),
}));

// Over-the-air JS updates (src/services/otaUpdates): the HotUpdater TurboModule is native, so a
// render of App would fail at import. Here the update server has nothing newer for this binary.
jest.mock('@hot-updater/react-native', () => ({
  HotUpdater: { init: jest.fn(() => ({ checkForUpdate: jest.fn(() => Promise.resolve(null)) })) },
}));

// whisper.rn mock - use virtual mock since native module may not resolve
jest.mock('whisper.rn', () => ({
  initWhisper: jest.fn(() => Promise.resolve({
    id: 'test-whisper-id',
  })),
  releaseWhisper: jest.fn(() => Promise.resolve()),
  transcribeFile: jest.fn(() => Promise.resolve({
    result: 'Transcribed text',
    segments: [],
  })),
}), { virtual: true });

// whisper.rn's realtime transcriber: library JS over the native transcribeData and the microphone.
// The fake keeps every session, so a test can read what it was given and deliver the live preview
// one decoded slice at a time (emitSlice).
jest.mock('whisper.rn/realtime-transcription/RealtimeTranscriber', () => {
  const sessions: any[] = [];
  class RealtimeTranscriber {
    active = false;
    released = false;
    options: any;
    callbacks: any;
    constructor(_mockDependencies: any, mockOptions: any, mockCallbacks: any) {
      this.options = mockOptions;
      this.callbacks = mockCallbacks;
      sessions.push(this);
    }
    async start() { this.active = true; }
    async stop() { this.active = false; }
    async release() { this.active = false; this.released = true; }
    emitSlice(text: string | undefined, sliceIndex = 0, recordingTime = 500) {
      this.callbacks?.onTranscribe?.({
        type: 'transcribe',
        sliceIndex,
        data: text === undefined ? undefined : { result: text },
        isCapturing: this.active,
        processTime: 10,
        recordingTime,
      });
    }
  }
  return { RealtimeTranscriber, __sessions: sessions };
}, { virtual: true });

// RN host-component native-measurement boundary. The RN jest preset stubs measure/measureInWindow as
// no-op jest.fns that never invoke their callback, so any component that anchors UI off a measured node
// (e.g. a dropdown whose open() runs INSIDE the measureInWindow callback) stalls in tests. Faithfully
// invoke the layout callback (x, y, width, height[, pageX, pageY]) so that real UI proceeds — the only
// non-faithful part of the preset's host mock for our flows.
jest.mock('react-native/jest/mockNativeComponent', () => {
  const ReactLocal = require('react');
  let tag = 1;
  return (viewName: string) => {
    const Component = class extends ReactLocal.Component {
      _nativeTag = tag++;
      render() {
        const self = this as unknown as { props: Record<string, unknown> & { children?: unknown } };
        return ReactLocal.createElement(viewName, self.props, self.props.children);
      }
      blur = jest.fn();
      focus = jest.fn();
      measure = (cb?: (...a: number[]) => void) => cb?.(0, 0, 100, 40, 0, 0);
      measureInWindow = (cb?: (...a: number[]) => void) => cb?.(0, 0, 100, 40);
      measureLayout = jest.fn();
      setNativeProps = jest.fn();
    };
    (Component as { displayName?: string }).displayName = viewName === 'RCTView' ? 'View' : viewName;
    return Component;
  };
});

// TouchableOpacity forwards refs to View. Give that public host boundary the same faithful
// measurement callback as mockNativeComponent so shared anchored controls work in rendered tests.
(require('react-native').View.prototype as {
  measureInWindow?: (callback: (...values: number[]) => void) => void;
}).measureInWindow = callback => callback(0, 0, 100, 40);

// react-native-audio-api mock
jest.mock('react-native-audio-api', () => ({
  AudioContext: jest.fn().mockImplementation(() => ({
    createBuffer: jest.fn().mockReturnValue({ copyToChannel: jest.fn() }),
    createBufferSource: jest.fn().mockReturnValue({
      connect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      playbackRate: { value: 1.0 },
      onEnded: null,
      buffer: null,
    }),
    destination: {},
    state: 'suspended',
    resume: jest.fn().mockResolvedValue(undefined),
    suspend: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  })),
  AudioManager: {
    setAudioSessionOptions: jest.fn(),
    setAudioSessionActivity: jest.fn().mockResolvedValue(true),
    checkRecordingPermissions: jest.fn().mockResolvedValue('Granted'),
  },
  AudioRecorder: jest.fn().mockImplementation(() => ({
    enableFileOutput: jest.fn().mockReturnValue({ status: 'success', path: '/mock/audio/input.wav' }),
    start: jest.fn().mockReturnValue({ status: 'success', path: '/mock/audio/input.wav' }),
    stop: jest.fn().mockReturnValue({ status: 'success', path: '/mock/audio/input.wav', size: 1024, duration: 1.0 }),
    pause: jest.fn(),
    resume: jest.fn(),
    isRecording: jest.fn().mockReturnValue(false),
    isPaused: jest.fn().mockReturnValue(false),
  })),
  FileFormat: { Wav: 0, Caf: 1, M4A: 2, Flac: 3 },
  FileDirectory: { Document: 0, Cache: 1 },
  BitDepth: { Bit8: 0, Bit16: 1, Bit24: 2, Bit32: 3 },
  IOSAudioQuality: { Min: 0, Low: 1, Medium: 2, High: 3, Max: 4 },
  FlacCompressionLevel: { L0: 0, L5: 5, L8: 8 },
}), { virtual: true });

// @react-native-community/slider mock
jest.mock('@react-native-community/slider', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: View };
});

// react-native-executorch mock
// A voice carries its own assets (embedding + tagger + lexicon) in addition to
// the two shared core .pte models — mirror that so completeness checks
// (_activeVoiceSources) have a realistic full asset set to validate against.
const mockKokoroConfig = (voice: string, language: string) => ({
  model: {
    durationPredictorSource: `https://example.test/kokoro/${language}/duration_predictor.pte`,
    synthesizerSource: `https://example.test/kokoro/${language}/synthesizer.pte`,
  },
  voiceSource: `https://example.test/kokoro/voices/${voice}.bin`,
  phonemizerConfig: {
    lang: language,
    taggerSource: `https://example.test/kokoro/${language}/tagger.pt`,
    lexiconSource: `https://example.test/kokoro/${language}/lexicon.json`,
    neuralModelSource: `https://example.test/kokoro/${language}/phonemizer.pte`,
  },
});
jest.mock('react-native-executorch/legacy', () => ({
  // Faithful init leaf for the executorch native runtime (a genuine external native boundary):
  // initExecutorch registers the resource fetcher so the runtime is ready to load models through
  // it. With models faked at the fetcher + useTextToSpeech boundary there is nothing further to
  // emulate in-process, so it is a ready-signal (EngineBridge calls it at module import — without
  // this the pro TTS bootstrap throws "initExecutorch is not a function").
  initExecutorch: () => {},
  // useTextToSpeech is the executorch boundary the TTS bridge drives. The streaming/playback is
  // exercised end-to-end by the KokoroTTSBridge suite, which feeds chunks + drives onEnded through
  // the AudioContext itself; here stream() just resolves (the bridge owns the audio pump).
  useTextToSpeech: jest.fn(() => ({
    isReady: true,
    downloadProgress: 1,
    error: null,
    stream: jest.fn(() => Promise.resolve()),
    streamStop: jest.fn(),
  })),
  models: {
    text_to_speech: {
      kokoro: {
        en_us: {
          heart: () => mockKokoroConfig('af_heart', 'en-us'),
          river: () => mockKokoroConfig('af_river', 'en-us'),
          sarah: () => mockKokoroConfig('af_sarah', 'en-us'),
          adam: () => mockKokoroConfig('am_adam', 'en-us'),
          michael: () => mockKokoroConfig('am_michael', 'en-us'),
          santa: () => mockKokoroConfig('am_santa', 'en-us'),
        },
        en_gb: {
          emma: () => mockKokoroConfig('bf_emma', 'en-gb'),
          daniel: () => mockKokoroConfig('bm_daniel', 'en-gb'),
        },
        fr: { siwis: () => mockKokoroConfig('ff_siwis', 'fr') },
        es: {
          dora: () => mockKokoroConfig('ef_dora', 'es'),
          alex: () => mockKokoroConfig('em_alex', 'es'),
        },
        it: {
          sara: () => mockKokoroConfig('if_sara', 'it'),
          nicola: () => mockKokoroConfig('im_nicola', 'it'),
        },
        pt: {
          dora: () => mockKokoroConfig('pf_dora', 'pt'),
          santa: () => mockKokoroConfig('pm_santa', 'pt'),
        },
        hi: {
          alpha: () => mockKokoroConfig('hf_alpha', 'hi'),
          omega: () => mockKokoroConfig('hm_omega', 'hi'),
          psi: () => mockKokoroConfig('hm_psi', 'hi'),
        },
        pl: { mateusz: () => mockKokoroConfig('pm_mateusz', 'pl') },
        de: { anna: () => mockKokoroConfig('df_anna', 'de') },
      },
    },
  },
  KOKORO_AMERICAN_ENGLISH_FEMALE_HEART: mockKokoroConfig('af_heart', 'en-us'),
  KOKORO_AMERICAN_ENGLISH_FEMALE_RIVER: mockKokoroConfig('af_river', 'en-us'),
  KOKORO_AMERICAN_ENGLISH_FEMALE_SARAH: mockKokoroConfig('af_sarah', 'en-us'),
  KOKORO_AMERICAN_ENGLISH_MALE_ADAM: mockKokoroConfig('am_adam', 'en-us'),
  KOKORO_AMERICAN_ENGLISH_MALE_MICHAEL: mockKokoroConfig('am_michael', 'en-us'),
  KOKORO_AMERICAN_ENGLISH_MALE_SANTA: mockKokoroConfig('am_santa', 'en-us'),
  KOKORO_BRITISH_ENGLISH_FEMALE_EMMA: mockKokoroConfig('bf_emma', 'en-gb'),
  KOKORO_BRITISH_ENGLISH_MALE_DANIEL: mockKokoroConfig('bm_daniel', 'en-gb'),
  KOKORO_FRENCH_FEMALE_SIWIS: mockKokoroConfig('ff_siwis', 'fr'),
  KOKORO_SPANISH_FEMALE_DORA: mockKokoroConfig('ef_dora', 'es'),
  KOKORO_SPANISH_MALE_ALEX: mockKokoroConfig('em_alex', 'es'),
  KOKORO_ITALIAN_FEMALE_SARA: mockKokoroConfig('if_sara', 'it'),
  KOKORO_ITALIAN_MALE_NICOLA: mockKokoroConfig('im_nicola', 'it'),
  KOKORO_PORTUGUESE_FEMALE_DORA: mockKokoroConfig('pf_dora', 'pt'),
  KOKORO_PORTUGUESE_MALE_SANTA: mockKokoroConfig('pm_santa', 'pt'),
  KOKORO_HINDI_FEMALE_ALPHA: mockKokoroConfig('hf_alpha', 'hi'),
  KOKORO_HINDI_MALE_OMEGA: mockKokoroConfig('hm_omega', 'hi'),
  KOKORO_HINDI_MALE_PSI: mockKokoroConfig('hm_psi', 'hi'),
  KOKORO_POLISH_MALE_MATEUSZ: mockKokoroConfig('pm_mateusz', 'pl'),
  KOKORO_GERMAN_FEMALE_ANNA: mockKokoroConfig('df_anna', 'de'),
  // The image safety classifier (contentSafety/imageSafety.ts) at the executorch native boundary.
  // Default: every image scores safe. A test sets globalThis.__nsfwClassifier to change the score
  // (nsfw for every image, or scores for one per image in order),
  // make loading fail, or read which images were classified.
  ClassificationModule: {
    fromCustomModel: jest.fn(async (modelSource: string) => {
      const fake = (globalThis as any).__nsfwClassifier ?? {};
      if (fake.loadError) throw fake.loadError;
      fake.loadedFrom?.push?.(modelSource);
      return {
        forward: jest.fn(async (uri: string) => {
          fake.classified?.push?.(uri);
          if (fake.forwardError) throw fake.forwardError;
          // fake.scores: one score per call, in order (a clip's frames); otherwise fake.nsfw for every call.
          const next = Array.isArray(fake.scores) && fake.scores.length ? fake.scores.shift() : undefined;
          const nsfw = typeof next === 'number' ? next : typeof fake.nsfw === 'number' ? fake.nsfw : 0.01;
          return { NSFW: nsfw, SFW: 1 - nsfw };
        }),
        delete: jest.fn(() => { fake.deleted = (fake.deleted ?? 0) + 1; }),
      };
    }),
  },
}));

// react-native-executorch-bare-resource-fetcher mock.
// Default: nothing on disk. Tests override listDownloadedModels per case.
jest.mock(
  'react-native-executorch-bare-resource-fetcher',
  () => ({
    BareResourceFetcher: {
      listDownloadedModels: jest.fn(async () => [] as string[]),
      listDownloadedFiles: jest.fn(async () => [] as string[]),
      deleteResources: jest.fn(async () => {}),
      fetch: jest.fn(async () => {}),
    },
  }),
  { virtual: true },
);

// OGAI-E's SDK asks for the same files by the package's own name.
jest.mock('@dr.pogodin/react-native-fs', () => require('react-native-fs'));

// react-native-fs mock
jest.mock('react-native-fs', () => {
  const exists = jest.fn((_path: string) => Promise.resolve(false));
  const stat = jest.fn((_path: string) =>
    Promise.resolve({ size: 1000000, isFile: () => true }),
  );
  const readDir = jest.fn(async (parent: string) => {
    // Production now asks the parent directory for safe file metadata because RNFS.stat can abort
    // iOS on stale paths. Keep old native-boundary fixtures valid: their latest exists(path) and
    // stat(path) answers describe the directory entry without a second exists call.
    const lastExistsCall = exists.mock.calls.at(-1);
    const requestedPath = lastExistsCall?.[0];
    if (typeof requestedPath !== 'string') return [];
    const fullPath = requestedPath.startsWith('file://')
      ? decodeURIComponent(requestedPath.slice(7))
      : requestedPath;
    const cut = fullPath.lastIndexOf('/');
    const actualParent = cut === 0 ? '/' : fullPath.slice(0, cut);
    if (cut < 0 || actualParent !== parent) return [];
    const existsResult = exists.mock.results.at(-1)?.value;
    if (!(await existsResult)) return [];
    const facts = await stat(requestedPath);
    return [
      {
        name: fullPath.slice(cut + 1),
        path: fullPath,
        size: facts.size,
        mtime: (facts as { mtime?: Date }).mtime,
        isFile: facts.isFile ?? (() => true),
        isDirectory:
          (facts as { isDirectory?: () => boolean }).isDirectory ??
          (() => false),
      },
    ];
  });
  return {
    DocumentDirectoryPath: '/mock/documents',
    CachesDirectoryPath: '/mock/caches',
    ExternalDirectoryPath: '/mock/external',
    MainBundlePath: '/mock/bundle',
    downloadFile: jest.fn(() => ({
      jobId: 1,
      promise: Promise.resolve({ statusCode: 200, bytesWritten: 1000 }),
    })),
    stopDownload: jest.fn(),
    exists,
    mkdir: jest.fn(() => Promise.resolve()),
    unlink: jest.fn(() => Promise.resolve()),
    readDir,
    readFile: jest.fn(() => Promise.resolve('')),
    writeFile: jest.fn(() => Promise.resolve()),
    stat,
    read: jest.fn(() => Promise.resolve('GGUF')),
    copyFile: jest.fn(() => Promise.resolve()),
    copyFileAssets: jest.fn(() => Promise.resolve()),
    moveFile: jest.fn(() => Promise.resolve()),
    hash: jest.fn(() => Promise.resolve('mockhash')),
  };
});

// react-native-device-info mock
jest.mock('react-native-device-info', () => ({
  getTotalMemory: jest.fn(() => Promise.resolve(8 * 1024 * 1024 * 1024)), // 8GB
  getUsedMemory: jest.fn(() => Promise.resolve(4 * 1024 * 1024 * 1024)), // 4GB
  getFreeDiskStorage: jest.fn(() => Promise.resolve(50 * 1024 * 1024 * 1024)), // 50GB
  getModel: jest.fn(() => 'Test Device'),
  getSystemName: jest.fn(() => 'Android'),
  getSystemVersion: jest.fn(() => '13'),
  // The build's own identity, which is what the UI and a feedback report read (src/utils/appVersion).
  // Synchronous in the real package too - these are native build constants, not a lookup.
  getVersion: jest.fn(() => '0.0.103'),
  getBuildNumber: jest.fn(() => '1784144537'),
  isEmulator: jest.fn(() => Promise.resolve(false)),
  getDeviceId: jest.fn(() => 'test-device-id'),
  getHardware: jest.fn(() => Promise.resolve('unknown')),
  getIpAddress: jest.fn(() => Promise.resolve('192.168.1.20')),
  // Battery + form factor (analytics `battery_pct`, `charging`, `device_class`).
  getPowerState: jest.fn(() => Promise.resolve({ batteryLevel: 0.64, batteryState: 'unplugged', lowPowerMode: false })),
  isTablet: jest.fn(() => false),
  // Synchronous build/device identity the PostHog SDK reads for its app properties.
  getApplicationName: jest.fn(() => 'Off Grid'),
  getBundleId: jest.fn(() => 'ai.offgridmobile'),
  getManufacturerSync: jest.fn(() => 'Google'),
  isEmulatorSync: jest.fn(() => false),
  // Who installed the app (Android). Play is com.android.vending; adb / a sideload gives ''.
  getInstallerPackageName: jest.fn(() => Promise.resolve('com.android.vending')),
}));

// The stores' own review dialog (SKStoreReviewController / Play In-App Review) - the phone's UI.
jest.mock('react-native-in-app-review', () => ({
  __esModule: true,
  default: {
    isAvailable: jest.fn(() => true),
    RequestInAppReview: jest.fn(() => Promise.resolve(true)),
  },
}));

// react-native-image-picker mock
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(() => Promise.resolve({
    assets: [{
      uri: 'file:///mock/image.jpg',
      type: 'image/jpeg',
      fileName: 'image.jpg',
      width: 1024,
      height: 768,
    }],
  })),
  launchCamera: jest.fn(() => Promise.resolve({
    assets: [{
      uri: 'file:///mock/camera.jpg',
      type: 'image/jpeg',
      fileName: 'camera.jpg',
      width: 1024,
      height: 768,
    }],
  })),
}));

// react-native-keychain mock
jest.mock('react-native-keychain', () => ({
  setGenericPassword: jest.fn(() => Promise.resolve(true)),
  getGenericPassword: jest.fn(() => Promise.resolve(false)),
  resetGenericPassword: jest.fn(() => Promise.resolve(true)),
  ACCESSIBLE: {
    AFTER_FIRST_UNLOCK: 'AfterFirstUnlock',
    WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 'AccessibleWhenPasscodeSetThisDeviceOnly',
  },
  ACCESS_CONTROL: { BIOMETRY_ANY_OR_DEVICE_PASSCODE: 'BiometryAnyOrDevicePasscode' },
}));


// @react-native-voice/voice mock
jest.mock('@react-native-voice/voice', () => ({
  start: jest.fn(() => Promise.resolve()),
  stop: jest.fn(() => Promise.resolve()),
  destroy: jest.fn(() => Promise.resolve()),
  isAvailable: jest.fn(() => Promise.resolve(true)),
  onSpeechStart: null,
  onSpeechEnd: null,
  onSpeechResults: null,
  onSpeechError: null,
}));

// @react-native-documents/picker mock
jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(() => Promise.resolve([{
    uri: 'file:///mock/document.txt',
    name: 'document.txt',
    type: 'text/plain',
    size: 1234,
  }])),
  types: {
    allFiles: '*/*',
    plainText: 'text/plain',
    csv: 'text/csv',
    pdf: 'application/pdf',
  },
  isErrorWithCode: jest.fn(() => false),
  errorCodes: {
    OPERATION_CANCELED: 'OPERATION_CANCELED',
  },
}));

// @react-native-documents/viewer mock
jest.mock('@react-native-documents/viewer', () => ({
  viewDocument: jest.fn(() => Promise.resolve(null)),
  isErrorWithCode: jest.fn(() => false),
  errorCodes: {
    UNABLE_TO_OPEN: 'UNABLE_TO_OPEN',
  },
}));

// A Swipeable whose swipe-revealed right actions (delete buttons etc.) are RENDERED, so those gestures are
// reachable in tests (jest can't simulate the drag, but the actions a swipe reveals become tappable). Used
// for both the barrel export and the direct import below.
const makeMockSwipeable = () => {
  const React = require('react');
  const { View } = require('react-native');
  return ({ children, renderRightActions, renderLeftActions }: { children?: unknown; renderRightActions?: () => unknown; renderLeftActions?: () => unknown }) =>
    React.createElement(View, {}, children as never, renderRightActions ? (renderRightActions() as never) : null, renderLeftActions ? (renderLeftActions() as never) : null);
};

// react-native-gesture-handler mock
jest.mock('react-native-gesture-handler', () => {
  const MockView = 'View';
  const MockSwipeable = makeMockSwipeable();
  const mockGestureBuilder = () => {
    const gesture: any = {
      activeOffsetX: () => gesture,
      activeOffsetY: () => gesture,
      minDuration: () => gesture,
      onStart: () => gesture,
      onUpdate: () => gesture,
      onEnd: () => gesture,
      // The alive layer's listen-only gesture (AliveProvider): its touch callbacks are worklets.
      onTouchesDown: () => gesture,
      onTouchesMove: () => gesture,
      onTouchesUp: () => gesture,
      onTouchesCancelled: () => gesture,
    };
    return gesture;
  };
  return {
    Swipeable: MockSwipeable,
    GestureHandlerRootView: MockView,
    GestureDetector: MockView,
    ScrollView: MockView,
    PanGestureHandler: MockView,
    TapGestureHandler: MockView,
    State: {},
    Directions: {},
    Gesture: {
      Pan: mockGestureBuilder,
      Tap: mockGestureBuilder,
      LongPress: mockGestureBuilder,
      Manual: mockGestureBuilder,
      Race: (..._gestures: any[]) => ({}),
      Simultaneous: (..._gestures: any[]) => ({}),
      Exclusive: (..._gestures: any[]) => ({}),
    },
  };
});

// Mock the direct import of Swipeable
jest.mock('react-native-gesture-handler/Swipeable', () => makeMockSwipeable());

// react-native-worklets mock — must come before reanimated
jest.mock('react-native-worklets', () => ({}));

// react-native-reanimated mock — fully manual to avoid loading native worklets
jest.mock('react-native-reanimated', () => {
  const { View, Text, Image, ScrollView } = require('react-native');
  return {
    __esModule: true,
    default: {
      createAnimatedComponent: (component: any) => component || View,
      ScrollView,
      addWhitelistedNativeProps: jest.fn(),
      addWhitelistedUIProps: jest.fn(),
      View,
      Text,
      Image,
    },
    useSharedValue: jest.fn((init: any) => ({ value: init })),
    useAnimatedStyle: jest.fn((fn: any) => fn()),
    useDerivedValue: jest.fn((fn: any) => ({ value: fn() })),
    // AliveProvider's scroll link: the ref, its offset, and the reaction that carries it to the field.
    useAnimatedRef: jest.fn(() => ({ current: null })),
    useScrollOffset: jest.fn(() => ({ value: 0 })),
    useAnimatedReaction: jest.fn(),
    useAnimatedProps: jest.fn((fn: any) => fn()),
    useReducedMotion: jest.fn(() => false),
    ReducedMotionConfig: () => null,
    ReduceMotion: { System: 'system', Always: 'always', Never: 'never' },
    css: {
      keyframes: (frames: unknown) => frames,
      create: (styles: unknown) => styles,
    },
    withSpring: jest.fn((val: any) => val),
    withTiming: jest.fn((val: any) => val),
    withDelay: jest.fn((_: any, val: any) => val),
    withSequence: jest.fn((...vals: any[]) => vals[vals.length - 1]),
    withRepeat: jest.fn((val: any) => val),
    cancelAnimation: jest.fn(),
    Easing: {
      linear: jest.fn(),
      ease: jest.fn(),
      bezier: jest.fn(() => jest.fn()),
      in: jest.fn(),
      out: jest.fn(),
      inOut: jest.fn(),
    },
    FadeIn: { duration: jest.fn().mockReturnThis(), delay: jest.fn().mockReturnThis() },
    FadeOut: { duration: jest.fn().mockReturnThis(), delay: jest.fn().mockReturnThis() },
    FadeInDown: {
      duration: jest.fn().mockReturnThis(),
      delay: jest.fn().mockReturnThis(),
      springify: jest.fn().mockReturnThis(),
      damping: jest.fn().mockReturnThis(),
    },
    SlideInDown: { duration: jest.fn().mockReturnThis() },
    SlideOutDown: { duration: jest.fn().mockReturnThis() },
    LinearTransition: { duration: jest.fn().mockReturnThis() },
    Layout: { duration: jest.fn().mockReturnThis() },
    createAnimatedComponent: (component: any) => component || View,
  };
});

// react-native-haptic-feedback mock
jest.mock('react-native-haptic-feedback', () => ({
  trigger: jest.fn(),
}));





// @op-engineering/op-sqlite mock
jest.mock('@op-engineering/op-sqlite', () => {
  const mockResults = { rows: [], insertId: 0, rowsAffected: 0 };
  const mockDb = {
    executeSync: jest.fn(() => mockResults),
    execute: jest.fn(() => Promise.resolve(mockResults)),
    close: jest.fn(),
    delete: jest.fn(),
    // op-sqlite's real DB answers where its file lives (Storage sizes the document index, 8bc6073e3).
    getDbPath: jest.fn(() => '/mock/databases/rag.db'),
  };
  return {
    open: jest.fn(() => mockDb),
  };
});

// react-native-zip-archive mock
jest.mock('react-native-zip-archive', () => ({
  unzip: jest.fn(() => Promise.resolve('/mock/unzipped/path')),
  zip: jest.fn(() => Promise.resolve('/mock/zipped/path')),
}));


// Mock react-native-vector-icons
jest.mock('react-native-vector-icons/Feather', () => 'Icon');

// react-native-screens mock — the native Screen/ScreenStack components are undefined in jest, which
// crashes @react-navigation/native-stack ($$typeof undefined). Map them to plain Views so a REAL
// NavigationContainer + navigator mounts and real cross-screen navigation can be driven in tests.
jest.mock('react-native-screens', () => {
  const RN = require('react-native');
  const noop = () => {};
  const base: Record<string, unknown> = {
    enableScreens: noop, enableFreeze: noop, screensEnabled: () => false,
    Screen: RN.View, ScreenContainer: RN.View, ScreenStack: RN.View, ScreenStackHeaderConfig: RN.View,
    NativeScreen: RN.View, NativeScreenContainer: RN.View, FullWindowOverlay: RN.View,
  };
  return new Proxy(base, { get: (t, p) => (p in t ? t[p as string] : RN.View) });
});

// react-native-safe-area-context mock — use the library's SHIPPED jest mock, which exports the full
// surface (SafeAreaInsetsContext / SafeAreaFrameContext / initialWindowMetrics) that @react-navigation's
// SafeAreaProviderCompat reads. The old hand-rolled mock omitted the contexts, so a real
// NavigationContainer could not mount (useContext(undefined)).
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// ============================================================================
// Global Test Utilities
// ============================================================================

const { Animated } = require('react-native');

const instantAnimation = (value?: { setValue?: (next: number) => void }, toValue?: number) => ({
  start: (callback?: (result: { finished: boolean }) => void) => {
    if (typeof toValue === 'number') {
      value?.setValue?.(toValue);
    }
    callback?.({ finished: true });
  },
  stop: jest.fn(),
  reset: jest.fn(),
});

jest.spyOn(Animated, 'timing').mockImplementation((value: any, config: any) => instantAnimation(value, config?.toValue) as any);
jest.spyOn(Animated, 'spring').mockImplementation((value: any, config: any) => instantAnimation(value, config?.toValue) as any);
jest.spyOn(Animated, 'delay').mockImplementation(() => instantAnimation() as any);
function makeGroupAnimation(animations: any[]) {
  return {
    start: (callback?: (result: { finished: boolean }) => void) => {
      animations.forEach(animation => animation?.start?.());
      callback?.({ finished: true });
    },
    stop: jest.fn(),
    reset: jest.fn(),
  } as any;
}
jest.spyOn(Animated, 'sequence').mockImplementation((...args: unknown[]) =>
  makeGroupAnimation(args[0] as any[])
);
jest.spyOn(Animated, 'parallel').mockImplementation((...args: unknown[]) =>
  makeGroupAnimation(args[0] as any[])
);
jest.spyOn(Animated, 'stagger').mockImplementation((...args: unknown[]) => {
  const animations = args[1] as any[];
  return Animated.parallel(animations) as any;
});
jest.spyOn(Animated, 'loop').mockImplementation((animation: any) => ({
  start: (callback?: (result: { finished: boolean }) => void) => {
    animation?.start?.();
    callback?.({ finished: true });
  },
  stop: jest.fn(),
  reset: jest.fn(),
}) as any);

if (!shouldPrintJestConsole) {
  console.log = jest.fn();
  console.debug = jest.fn();
  console.info = jest.fn();
  console.warn = jest.fn();
  console.error = jest.fn();
}

// Reset all mocks before each test
beforeEach(() => {
  jest.clearAllMocks();
  clearMockStorage();
});

// Global test isolation for the native-boundary harness. Tests that call installNativeBoundary()
// jest.resetModules() mid-test, which forks React Testing Library so its OWN auto-cleanup can't register
// (requireRTL deliberately skips it to avoid the "hook after tests started" error). Without cleanup,
// mounted screens persist and their store/residency writes BLEED into the next test (order-dependent
// flakiness, far worse in-band). This afterEach requires RTL AFTER the test's resetModules, so it resolves
// the SAME post-reset instance the test rendered on, and unmounts its tree. It also drops the global
// `window` shim the harness installs for React 19's error reporter, so no true-global leaks across files.
afterEach(async () => {
  // Only unmount when a test actually rendered via requireRTL (which stashed its own cleanup here). Do NOT
  // require RTL fresh — after a test's resetModules that pulls a new module graph and breaks the next test.
  const g = globalThis as unknown as {
    __RTL_CLEANUP__?: () => void;
    __GEN_CLEANUP__?: () => Promise<void>;
  };
  if (g.__RTL_CLEANUP__) { try { g.__RTL_CLEANUP__(); } catch { /* already torn down */ } g.__RTL_CLEANUP__ = undefined; }
  // A generation left IN FLIGHT outlives its test. generationServiceHelpers schedules a 50ms token-buffer
  // flush; when a suite ends mid-reply that timer fires during the NEXT suite, which has since called
  // jest.resetModules(), so the chatStore the callback closed over is gone and it throws
  // "Cannot read properties of undefined (reading 'getState')" — failing whichever suite happened to be
  // running. That is why exactly one rendered suite failed per run, with a different name each time, and why
  // it always passed in isolation. Whoever started a generation registers the stop here.
  if (g.__GEN_CLEANUP__) { try { await g.__GEN_CLEANUP__(); } catch { /* already torn down */ } g.__GEN_CLEANUP__ = undefined; }
});

// Global timeout for async operations
jest.setTimeout(10000);
