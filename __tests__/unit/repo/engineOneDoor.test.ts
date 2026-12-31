/**
 * OGAI-E's public SDK is the one way to an engine: `run({ type, model, input })`. This app starts none, links none and
 * carries none, in TypeScript, Kotlin and Swift, in the open code and in Pro. Nothing is excused.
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
  read(file).replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '');
const saying = (what: RegExp, among: string[]): string[] =>
  among.filter(file => what.test(code(file)));

/** Libraries that run a model, or carry one that does. */
const AI_LIBRARY =
  /onnx|transformers|tensorflow|tfjs|tflite|(?<!o)llama|whisper|sherpa|kokoro|piper|vosk|parakeet|\bocr|tesseract|openvino|\bmlx|executorch|litert|mediapipe|mlkit|ml-kit|ai\.edge|gguf|ggml|diffusion|coreml|nsfw|torch|\bmnn|\bqnn|qualcomm|wake-?word|porcupine|picovoice|silero|\bvad\b|react-native-tts|native-voice\/voice/i;

const SCRIPTS = [
  ...files('App.tsx', /./),
  ...files('index.js', /./),
  ...files('src', /(?<!\.d)\.tsx?$/),
  ...files('pro', /(?<!\.d)\.tsx?$/),
];
const ENGINE_PACKAGE =
  /(?:from|require\(|import\()\s*['"](?:@ogai\/(?!react-native['"])|llama\.rn|whisper\.rn|react-native-executorch|onnxruntime|react-native-tts|@react-native-voice\/voice)[^'"]*['"]/;
const ENGINE_MODULE =
  /\b(?:LiteRTModule|MLXModule|OnnxModule|EngineHost|EnginePack|SystemSpeechModule|LocalDreamModule|CoreMLDiffusionModule|ImageGeneratorModule|VideoGenerationModule|WhisperCoreML\w*|Ogai(?:LiteRt|Probe|EnginePack|SdCpp|LocalDream|CoreMl|Onnx|Speech|Device))\b/;

it('reaches an engine only through the OGAI-E SDK', () => {
  expect(SCRIPTS.length).toBeGreaterThan(100);
  expect(saying(ENGINE_PACKAGE, SCRIPTS)).toEqual([]);
  expect(saying(ENGINE_MODULE, SCRIPTS)).toEqual([]);
});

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
  const carried = execFileSync(
    'git',
    ['ls-files', 'android', 'ios', 'assets'],
    { cwd: APP, encoding: 'utf8' },
  )
    .split('\n')
    .filter(file => file && fs.existsSync(path.join(APP, file)));
  const heavy =
    /\.(so|a|aar|dylib|dll|jar|onnx|pte|gguf|tflite|litertlm|mnn|bin|mlmodelc?|wasm)$|\.(xc)?framework\//;
  const found = carried
    .filter(file => heavy.test(file))
    .map(file => path.basename(file));
  expect([...new Set(found)].sort()).toEqual(
    [...MODELS, ...QUALCOMM, 'gradle-wrapper.jar'].sort(),
  );
});
