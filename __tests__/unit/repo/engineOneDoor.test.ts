/**
 * OGAI-E's public SDK is the one way to an engine: `run({ type, model, input })`. This app starts none, links none and
 * carries none, in TypeScript, JavaScript, Kotlin and Swift, in the open code, in Pro and in the shared packages, and it
 * copies none of OGAI-E's rules. A rule that still has a copy here is named with its file until that file is done.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '../../..');
const OUTSIDE = [
  '__tests__',
  'node_modules',
  'build',
  'Pods',
  '.gradle',
  '.cxx',
  'test',
  'androidTest',
  'OffgridMobileTests',
];

function files(at: string, kind: RegExp): string[] {
  const full = path.join(APP, at);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [at];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const inside = path.join(at, entry.name);
    if (entry.isDirectory())
      return OUTSIDE.includes(entry.name) ? [] : files(inside, kind);
    return kind.test(entry.name) ? [inside] : [];
  });
}
const read = (file: string): string =>
  fs.readFileSync(path.join(APP, file), 'utf8');
/** The file without its comments. */
const code = (file: string): string =>
  // `image/*` in a string opens no comment.
  read(file).replace(
    /(^|[\s;,({[=])\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm,
    (_all, before?: string) => before ?? '',
  );
const saying = (what: RegExp, among: string[]): string[] =>
  among.filter(file => what.test(code(file)));

/** Libraries that run a model, or carry one that does. */
const AI_LIBRARY =
  /onnx|transformers|tensorflow|tfjs|tflite|(?<!o)llama|whisper|sherpa|kokoro|piper|vosk|parakeet|\bocr|tesseract|openvino|\bmlx|executorch|litert|mediapipe|mlkit|ml-kit|ai\.edge|gguf|ggml|diffusion|coreml|nsfw|torch|\bmnn|\bqnn|qualcomm|wake-?word|porcupine|picovoice|silero|\bvad\b|react-native-tts|native-voice\/voice/i;

const SCRIPT = /(?<!\.d)(?<!\.test)\.[cm]?[jt]sx?$/;
const SCRIPTS = [
  ...files('App.tsx', /./),
  ...files('index.js', /./),
  ...files('src', SCRIPT),
  ...files('pro', SCRIPT),
];
/** The packages both apps share, wherever this checkout links them from. */
const SHARED = path.dirname(
  fs.realpathSync(path.join(APP, 'node_modules/@offgrid/models')),
);
const SHARED_SCRIPTS = fs
  .readdirSync(SHARED)
  .flatMap(name =>
    files(path.relative(APP, path.join(SHARED, name, 'src')), SCRIPT),
  );
const ENGINE_PACKAGE =
  /(?:from|require\(|import\()\s*['"](?:@ogai\/(?!react-native['"])|llama\.rn|whisper\.rn|react-native-executorch|onnxruntime|react-native-tts|@react-native-voice\/voice)[^'"]*['"]/;
const ENGINE_MODULE =
  /\b(?:LiteRTModule|MLXModule|OnnxModule|EngineHost|EnginePack|SystemSpeechModule|LocalDreamModule|CoreMLDiffusionModule|ImageGeneratorModule|VideoGenerationModule|WhisperCoreML\w*|Ogai(?:LiteRt|Probe|EnginePack|SdCpp|LocalDream|CoreMl|Onnx|Speech|Device))\b/;
/** The same for shared code, which may use `@ogai/router`: those are OGAI-E's own rules, and start nothing. */
const SHARED_ENGINE =
  /(?:from|require\(|import\()\s*['"](?:@ogai\/(?!(?:react-native|router)['"])|llama\.rn|whisper\.rn|react-native-executorch|onnxruntime|react-native-tts|@react-native-voice\/voice)[^'"]*['"]|\b(?:LiteRTModule|MLXModule|OnnxModule|SystemSpeechModule|LocalDreamModule|CoreMLDiffusionModule)\b/;

it('reaches an engine only through the OGAI-E SDK', () => {
  expect(SCRIPTS.length).toBeGreaterThan(100);
  expect(saying(ENGINE_PACKAGE, SCRIPTS)).toEqual([]);
  expect(saying(ENGINE_MODULE, SCRIPTS)).toEqual([]);
  expect(SHARED_SCRIPTS.length).toBeGreaterThan(100);
  expect(saying(SHARED_ENGINE, SHARED_SCRIPTS)).toEqual([]);
});

/** Every file that reaches native code by a name, and what answers. None of it is AI. */
const NATIVE_BY_NAME = {
  'pro/licensing/reinstallStore.ts': 'the license kept over a reinstall',
  'pro/memory/sharedRecordingFiles.ts': 'locked recordings',
  'pro/video/studio/filmComposer.ts': 'joining clips into a film',
  'src/components/settings/DictationAnywhere.tsx': 'the dictation keyboard',
  'src/services/appUpdates/native.ts': 'updating the app',
  'src/services/appUpdates/playUpdate.ts': 'updating the app',
  'src/services/backgroundDownloadService.ts': 'downloads',
  'src/services/bundledModel/port.ts': 'the models that come with the app',
  'src/services/dictationKeyboard.ts': 'the dictation keyboard',
  'src/services/exportGeneratedMedia.ts': 'saving and sharing a file',
  'src/services/hardware.ts': "the phone's memory",
  'src/services/modelManager/download.ts': 'downloads',
  'src/services/pdfExtractor.ts': 'the text of a PDF',
  'src/services/problemReport.ts': 'a report of a problem',
  'src/services/scribeEntry.ts': 'text shared from another app',
  'src/services/shareCard/index.ts': 'sharing a picture',
  'src/services/startupMemoryProbe.ts': 'which modules woke up at the start',
  'src/services/sync/fileChecksum.ts': 'checking a file',
  'src/services/sync/nativeBlobChannel.ts': 'the paired device',
  'src/services/sync/nativeClipboard.ts': 'the clipboard',
  'src/services/sync/nativeDirectorySource.ts': 'a folder the person picked',
  'src/services/sync/nativeMeshResidency.ts': 'staying reachable',
  'src/services/sync/nativeProximity.ts': 'finding devices nearby',
  'src/services/sync/nativeScreenshot.ts': 'screenshots',
  'src/services/vaultAutofill.ts': 'filling in passwords',
  'src/services/vaultAutofillEntry.ts': 'filling in passwords',
  'src/shims/react-native-fs.ts': 'checking a file',
  'src/utils/hardwareEnter.ts': 'the Enter key',
};

it('reaches no engine by the name of a native module', () => {
  const byName =
    /\bNativeModules\b|TurboModuleRegistry|requireNativeComponent|codegenNativeComponent|requireNativeModule/;
  expect(saying(byName, SCRIPTS).sort()).toEqual(
    Object.keys(NATIVE_BY_NAME).sort(),
  );
});

/** Every file that asks another program or computer something, and who answers. An address can sit in a variable, so the
 *  file is named, not the address. */
const ASKS_NO_ENGINE = {
  'pro/licensing/keygenClient.ts': 'the license server',
  'pro/mcp/mcpClient.ts': 'a connector the person added',
  'pro/mcp/oauth/metadata.ts': 'a connector the person added',
  'pro/mcp/oauth/tokenStore.ts': 'a connector the person added',
  'pro/memory/pairedReplay.ts': 'the paired computer',
  'src/services/analytics/client.ts': 'usage statistics',
  'src/services/appUpdates/selfUpdate.ts': 'our own updates',
  'src/services/bundledModel/port.ts': 'the app store, for a model of ours',
  'src/services/coreMLModelBrowser.ts': 'Hugging Face',
  'src/services/httpClient.ts': 'a server the person added',
  'src/services/httpClientUtils.ts': 'a server the person added',
  'src/services/huggingFaceModelBrowser.ts': 'Hugging Face',
  'src/services/huggingface.ts': 'Hugging Face',
  'src/services/modelCardReasoning.ts': 'Hugging Face',
  'src/services/networkDiscovery.ts': 'servers in the same network',
  'src/services/oauthLoopback.ts': 'the browser, after signing in',
  'src/services/offGridDesktopModels.ts': 'the paired computer',
  'src/services/pairedComputerSearch.ts': 'the paired computer',
  'src/services/proCheckout.ts': 'our own shop',
  'src/services/remoteMediaRuntime.ts': 'a server the person added',
  'src/services/sync/nativeSync.ts': 'the paired device',
  'src/services/tools/handlers.ts': 'the web, for a search',
  'src/stores/remoteModelCapabilities.ts': 'a server the person added',
  'src/stores/remoteServerHelpers.ts': 'a server the person added',
};

it('asks no engine over an address: everyone it talks to is named here', () => {
  const asks =
    /(?<![.\w])fetch\s*\(|\bglobalThis\.fetch\b|new (?:XMLHttpRequest|WebSocket|EventSource)\s*\(|\bTcpSocket\b/;
  expect(saying(asks, SCRIPTS).sort()).toEqual(
    Object.keys(ASKS_NO_ENGINE).sort(),
  );
});

/**
 * Rules OGAI-E owns, and every file here that still has a copy. `piece N` is the thread that empties the line (PLAN.md,
 * 1 Jan 2027); `no piece` still needs an owner. `stays` says the same words for another reason. The shared packages'
 * own copies are named in the computer app's test.
 */
const COPIED_RULES: [
  string,
  {
    says: RegExp;
    left: Record<string, string>;
    stays?: Record<string, string>;
  },
][] = [
  [
    'which chip to use',
    {
      says: /DEVICE_ROWS|planMobileFastestSettings|hexagonArch|\bvideoDevice\s*\(|recommendedAccelerator|ACCELERABLE_QUANTS|NPU_BATCH|preferGpuForImageGen|TIMED_SNAPDRAGONS/,
      left: {
        'pro/video/gatewayVideo.ts': 'no piece',
        'src/services/fastestSettings.ts': 'no piece',
        'src/services/hardware.ts': 'no piece',
        'src/services/modalityPlacement.ts': 'no piece',
        'src/services/ogaiEngine.ts': 'no piece',
        'src/services/phoneVideoPacks.ts': 'no piece',
        'src/utils/acceleration.ts': 'no piece',
      },
    },
  ],
  [
    'reading a tool request out of an answer',
    {
      says: /<\\?\/?tool_call|<\|tool_call|tool_call_start|<function=|<invoke|\[TOOL_CALLS\]/,
      left: {
        'pro/audio/streamingSpeech.ts': 'no piece',
        'src/services/generationToolLoop.ts': 'piece 1',
        'src/services/llmMessages.ts': 'no piece',
      },
    },
  ],
  [
    "reading an engine's log or failure",
    {
      says: /ggml_|ErrorDeviceLost|ErrorOutOfDeviceMemory|onEngineLog|\/[^'"\n]*out of memory[^'"\n]*\/i/,
      left: {
        'src/services/llmNativeLog.ts': 'piece 5',
        'src/utils/modelLoadCause.ts': 'no piece',
      },
      stays: {
        'src/services/analytics/values.ts': 'sorting our own error messages',
      },
    },
  ],
  [
    'what is inside a model file',
    {
      says: /['"]GGUF['"]|['"`.]block_count|head_count|unet\.mnn|LITERT_LM_VERSION/,
      left: {
        'pro/sync/modelPackageSink.ts': 'no piece',
        'src/screens/ModelsScreen/importHelpers.ts': 'no piece',
        'src/screens/ModelsScreen/useModelsScreen.ts': 'no piece',
        'src/services/activeModelService/memory.ts': 'no piece',
        'src/services/imageModelIntegrity.ts': 'no piece',
        'src/services/llmSafetyChecks.ts': 'no piece',
        'src/services/modelVersions.ts': 'no piece',
      },
    },
  ],
  [
    'the memory a model takes',
    {
      says: /OVERHEAD_MULTIPLIER|RAM_MULTIPLIER|kvBytes|modelBudgetFraction/,
      left: {
        'src/services/activeModelService/memory.ts': 'no piece',
        'src/services/activeModelService/types.ts': 'no piece',
        'src/services/hardware.ts': 'no piece',
        'src/services/memoryBudget.ts': 'no piece',
        'src/services/mnnGpuRoom.ts': 'no piece',
      },
    },
  ],
  [
    'writing several words at once',
    {
      says: /draft-dflash|ngram-cache/,
      left: {
        'src/services/draftHeads.ts': 'no piece',
        'src/services/llmHelpers.ts': 'piece 5',
        'src/services/mtpDetection.ts': 'no piece',
      },
    },
  ],
  [
    'where the thinking ends',
    {
      says: /\.replace\(\s*\/[^\n]*think/,
      left: { 'src/services/imageGenerationHelpers.ts': 'no piece' },
    },
  ],
  [
    'how to ask a model to think, and which ones can',
    {
      says: /enable_thinking|reasoning_strength|reasoning_format|(?:THINKING|TOOLS)_NAME_PATTERNS/,
      left: {
        'src/services/llmHelpers.ts': 'piece 5',
        'src/utils/ggufCapabilities.ts': 'no piece',
        'src/utils/messageContent.ts': 'piece 1',
      },
      stays: {
        'src/services/providers/openAICompatibleProvider.ts':
          'a server the person added',
        'src/stores/remoteModelCapabilities.ts': 'a server the person added',
      },
    },
  ],
];

it.each(COPIED_RULES)(
  'copies no rule about %s',
  (_rule, { says, left, stays }) => {
    expect(saying(says, SCRIPTS).sort()).toEqual(
      Object.keys({ ...left, ...stays }).sort(),
    );
  },
);

const NATIVE = ['android', 'ios', 'pro/native'].flatMap(at =>
  files(at, /\.(kt|java|swift|mm?|h|cpp)$/),
);
/** An engine or the system's own models used in native code, or a program or library of our own started from it. */
const NATIVE_ENGINE =
  /ai\.onnxruntime|org\.tensorflow|org\.pytorch|com\.google\.(?:mediapipe|mlkit|ai\.edge)|android\.speech|import (?:CoreML|MLX\w*|LiteRT\w*|Speech|Vision|NaturalLanguage|FoundationModels|StableDiffusion)\b|SFSpeechRecognizer|AVSpeechSynthesizer|ProcessBuilder|getRuntime\(\)\.exec|System\.load(?:Library)?\(|\bdlopen\(|DexClassLoader/;

it('has no engine in its Kotlin and Swift', () => {
  expect(NATIVE.length).toBeGreaterThan(20);
  expect(saying(NATIVE_ENGINE, NATIVE)).toEqual([]);
});

it('installs no AI library, from npm, Gradle or CocoaPods', () => {
  const npm = [
    'package.json',
    'pro/package.json',
    'pro/native/film/package.json',
  ].flatMap(file => {
    if (!fs.existsSync(path.join(APP, file))) return [];
    const { dependencies, devDependencies, optionalDependencies } = JSON.parse(
      read(file),
    );
    return Object.keys({
      ...dependencies,
      ...devDependencies,
      ...optionalDependencies,
    });
  });
  const gradle = ['android', 'pro/native'].flatMap(at =>
    files(at, /\.gradle(\.kts)?$/),
  );
  // implementation("group:name:version"), and the same without brackets.
  const android = gradle.flatMap(file =>
    [
      ...code(file).matchAll(
        /\b\w*(?:mplementation|[aA]pi|ompileOnly|untimeOnly|classpath)\s*\(?\s*['"]([^'"]+)['"]/g,
      ),
    ].map(m => m[1]),
  );
  const pods = [
    ...files('ios/Podfile', /./),
    ...files('pro/native', /\.podspec$/),
  ].flatMap(file =>
    [
      ...read(file).matchAll(/^\s*(?:pod|s\.dependency)\s+['"]([^'"]+)['"]/gm),
    ].map(m => m[1]),
  );
  expect(npm.length).toBeGreaterThan(50);
  expect(android).toContain('io.legere:pdfiumandroid:1.0.35');
  expect(pods).toContain('OffgridFonts');
  expect(
    [...npm, ...android, ...pods].filter(name => AI_LIBRARY.test(name)),
  ).toEqual([]);
});

/**
 * Swift packages the Xcode project names for OGAI-E: a static pod can't bring their GPU programs into the app, so
 * OGAI-E's podspec asks the app target to link them. No code here uses them.
 */
const FOR_OGAI_E = [
  'mlx-swift-lm',
  'swift-transformers',
  'ml-stable-diffusion',
];

it("links no Swift package that runs a model, but the three OGAI-E's podspec asks for", () => {
  const project = read('ios/OffgridMobile.xcodeproj/project.pbxproj');
  const packages = [
    ...project.matchAll(/repositoryURL = "[^"]*\/([^"/]+?)(?:\.git)?";/g),
  ].map(m => m[1]);
  expect(packages.filter(name => !FOR_OGAI_E.includes(name))).toEqual([
    'swift-sodium',
  ]);
});

const HEAVY =
  /\.(so|a|aar|dylib|dll|exe|jar|onnx|pte|gguf|safetensors|tflite|litertlm|mnn|bin|mlmodelc?|wasm|zip|gz|xz|7z)$|\.(xc)?framework\//;
const tracked = (at: string): string[] =>
  execFileSync('git', ['ls-files'], {
    cwd: at,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(file => file && fs.existsSync(path.join(at, file)));

/** The two models the app comes with, for OGAI-E to run: search, and the check on every picture that is made. */
const MODELS = ['all-MiniLM-L6-v2-Q8_0.gguf', 'nsfw_384_xnnpack_fp32.pte'];

/** Qualcomm's libraries for the Snapdragon NPU, the ones 0.0.136 shipped. OGAI-E loads them; no code here does. */
const QUALCOMM = [
  'Htp',
  'System',
  ...[68, 69, 73, 75, 79, 81].flatMap(v => [
    `HtpV${v}`,
    `HtpV${v}Skel`,
    `HtpV${v}Stub`,
  ]),
].map(name => `libQnn${name}.so`);

it("carries no engine, only the two models it comes with and Qualcomm's libraries", () => {
  const carried = tracked(APP);
  const found = carried
    .filter(file => HEAVY.test(file))
    .map(file => path.basename(file));
  expect([...new Set(found)].sort()).toEqual(
    [...MODELS, ...QUALCOMM, 'gradle-wrapper.jar'].sort(),
  );
});

it('carries no engine and no model in Pro', () => {
  const pro = path.join(APP, 'pro');
  const here = fs.existsSync(path.join(pro, 'package.json')) ? [pro] : [];
  expect(here.flatMap(tracked).filter(file => HEAVY.test(file))).toEqual([]);
});
