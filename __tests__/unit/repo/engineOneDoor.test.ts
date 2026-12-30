/**
 * OGAI-E's public SDK is the one way to an engine. Code that reaches an engine package or an engine's native module
 * itself skips the chip rules, the fallback and the record of what ran.
 */
import fs from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '../../..');

// What still has to move. A file leaves this list when its engine runs through the SDK's run(); nothing may join it.
const STILL_RUNS_AN_ENGINE = [
  // Search on the NPU
  'src/services/onnxSearch.ts',
  // Pictures and video
  'src/services/contentSafety/imageSafety.ts',
  'src/services/hardware.ts',
  // Local Dream: its licence keeps it out of OGAI-E. It plugs into run() from here (Mac, 30 Dec 2026).
  'src/services/localDreamEngine.ts',
];

const ENGINE_PACKAGE =
  /(?:from|require\(|import\()\s*['"](?:@ogai\/llama\.rn|llama\.rn|whisper\.rn|react-native-executorch[\w-]*|onnxruntime[\w-]*|react-native-tts|@react-native-voice\/voice|@ogai\/react-native\/|@ogai\/router)[^'"]*['"]/;
const ENGINE_MODULE =
  /\b(?:LiteRTModule|OgaiLiteRt|MLXModule|OnnxModule|OgaiProbe|OgaiEnginePack|EngineHost|EnginePack|SystemSpeechModule|LocalDreamModule|CoreMLDiffusionModule|ImageGeneratorModule|VideoGenerationModule|OgaiSdCpp|OgaiCoreMl|WhisperCoreML\w*)\b/;

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', 'node_modules'].includes(entry.name) ? [] : sources(at);
    return /(?<!\.d)\.tsx?$/.test(entry.name) ? [at] : [];
  });
}
const code = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '');

it('reaches an engine only through the OGAI-E SDK', () => {
  const pro = path.join(APP, 'pro');
  const hasPro = fs.existsSync(path.join(pro, 'audio'));
  const own = [path.join(APP, 'App.tsx'), ...sources(path.join(APP, 'src')), ...(hasPro ? sources(pro) : [])]
    .filter(file => ENGINE_PACKAGE.test(code(file)) || ENGINE_MODULE.test(code(file)))
    .map(file => path.relative(APP, file));
  // The public copy of the app has no pro folder.
  expect(own.sort()).toEqual(STILL_RUNS_AN_ENGINE.filter(file => hasPro || !file.startsWith('pro/')).sort());
});
