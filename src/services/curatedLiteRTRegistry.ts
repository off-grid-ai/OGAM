import { DownloadedModel, ModelFile, ModelInfo } from '../types';
import type { MobileLiteRTCatalogEntry } from '@offgrid/models';
import { Platform } from 'react-native';
import { fileExceedsBudget, textModelBudget } from './memoryBudget';
import { registerBundledCatalog, useWithRemoteCatalog, withRemoteCatalog } from '../stores/modelCatalogStore';

// Synthetic parent id for the curated LiteRT models. Used both as the model id
// in the ModelsScreen browser and as the download id in onboarding so a model
// downloaded in either place resolves to the same `${LITERT_PARENT_ID}/${file}`.
export const LITERT_PARENT_ID = 'offgrid/litert-recommended';

/**
 * The shared catalog shape (@offgrid/models). `maxContextTokens` is the supported context for the
 * pinned artifact, not the default load budget. `confirmDownload` is warning COPY to surface before
 * downloading this file — DATA only, not a device-blind "always warn" flag. Whether the warning
 * actually shows is a device-aware decision made by the caller (fileExceedsBudget: the file's size
 * vs this device's RAM budget). A device that comfortably fits the model shows no warning; one that
 * doesn't warns with this copy.
 */
export type CuratedLiteRTEntry = MobileLiteRTCatalogEntry & {
  /**
   * false: the entry stays, so an imported copy still gets its name, context cap and CPU twin, but the
   * Models tab and onboarding do not offer it for download. A later build that beats the CPU flips it.
   */
  offered?: boolean;
};

export const CURATED_LITERT_ENTRIES: readonly CuratedLiteRTEntry[] = [
  {
    fileName: 'gemma-4-E2B-it.litertlm',
    hfRepoId: 'litert-community/gemma-4-E2B-it-litert-lm',
    commitHash: '6e5c4f1e395deb959c494953478fa5cec4b8008f',
    sizeBytes: 2588147712,
    displayName: 'Gemma 4 E2B',
    highlight: 'Up to 2x faster than CPU via GPU',
    liteRTVision: true,
    liteRTAudio: true,
    // Google's Gallery 1_0_19 allowlist, same repo, revision, file and byte size:
    // https://github.com/google-ai-edge/gallery/blob/main/model_allowlists/1_0_19.json
    maxContextTokens: 32000,
  },
  {
    fileName: 'gemma-4-E4B-it.litertlm',
    hfRepoId: 'litert-community/gemma-4-E4B-it-litert-lm',
    commitHash: '28299f30ee4d43294517a4ac93abd6163412f07f',
    sizeBytes: 3659530240,
    displayName: 'Gemma 4 E4B',
    highlight: 'Higher quality, same hardware efficiency as E2B',
    liteRTVision: true,
    liteRTAudio: true,
    maxContextTokens: 32000,
    confirmDownload: {
      title: 'Warning',
      message:
        "The model you have selected may exceed your device's memory and might not run reliably. For the best experience, try a smaller model.",
    },
  },
  // Builds compiled ahead of time for one Google Tensor generation's NPU (TPU). Each is listed only on
  // a phone with that chip (@offgrid/models liteRtFileRunsHere) and loads on the NPU only (litert.ts
  // resolveLiteRTBackend): no CPU or GPU tier can run TPU bytecode. Their KV cache is compiled in at
  // 4096 tokens.
  //
  // Gemma 3 1B for Tensor G5 (Pixel 10): litert-community build, int4 weights, 16-bit activations,
  // int8 KV cache. sha256 543d82d9… (the repo's MANIFEST.md). Files from before 2026-12-22 ran at
  // ~0.1 tok/s on LiteRT-LM 0.20+. Only builds that answered right on their own Pixel's NPU are kept:
  // the G5 file on a Pixel 10 (Test Lab tpu10-g5, 27 Dec). The G3 and G4 builds follow once proven.
  // Not offered: on a Pixel 10 (tpu11-g5) its first word tied the same model on the CPU (2.52 s vs 2.59 s)
  // and it wrote 2.2x slower (17.1 vs 36.9 tok/s); 3 of 6 long first messages with tools came back empty
  // (tpu13-pre). Offered again when a build has a quicker first word and answers every time.
  {
    fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm',
    hfRepoId: 'litert-community/Gemma3-1B-IT-Tensor-NPU',
    commitHash: '18ac343ded21d819579563dd4a71b143ef681294',
    sizeBytes: 1036926352,
    displayName: 'Gemma 3 1B (Tensor NPU)',
    highlight: 'Runs on the Pixel 10 Tensor NPU',
    liteRTVision: false,
    liteRTAudio: false,
    maxContextTokens: 4096,
    offered: false,
  },
  // Gemma 4 E2B for Tensor G5, Google's own build. On a Pixel 10 Pro XL with current firmware it reads 1,955 tok/s
  // against 257 on the CPU, first word 0.18 s against 1.07 s (AI Edge Gallery, 28 Dec 2026). It needs NPU driver
  // 0.18 (TensorTpu.kt); Test Lab's Pixel 10 has 0.14 and refuses it. The file carries picture and sound encoders.
  {
    fileName: 'gemma-4-E2B-it_Google_Tensor_G5.litertlm',
    hfRepoId: 'litert-community/gemma-4-E2B-it-litert-lm',
    commitHash: 'c6a1202a829ddd234650c1adaebfa7215c935c8b',
    sizeBytes: 3206299658,
    displayName: 'Gemma 4 E2B (Tensor NPU)',
    highlight: 'Runs on the Pixel 10 Tensor NPU',
    liteRTVision: true,
    liteRTAudio: true,
    maxContextTokens: 4096,
  },
  // The same two models for Tensor G6 (Pixel 11 range), behind the same driver check. Gemma 3 1B: its publisher
  // measured 771 tok/s reading, 29.8 writing and a first word in 0.20 s on a Pixel 11 Pro XL (22 Dec 2026).
  {
    fileName: 'gemma-4-E2B-it_Google_Tensor_G6.litertlm',
    hfRepoId: 'litert-community/gemma-4-E2B-it-litert-lm',
    commitHash: 'c6a1202a829ddd234650c1adaebfa7215c935c8b',
    sizeBytes: 3453960202,
    displayName: 'Gemma 4 E2B (Tensor NPU)',
    highlight: 'Runs on the Pixel 11 Tensor NPU',
    liteRTVision: true,
    liteRTAudio: true,
    maxContextTokens: 4096,
  },
  {
    fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G6.litertlm',
    hfRepoId: 'litert-community/Gemma3-1B-IT-Tensor-NPU',
    commitHash: '18ac343ded21d819579563dd4a71b143ef681294',
    sizeBytes: 1062256016,
    displayName: 'Gemma 3 1B (Tensor NPU)',
    highlight: 'Runs on the Pixel 11 Tensor NPU',
    liteRTVision: false,
    liteRTAudio: false,
    maxContextTokens: 4096,
  },
];
registerBundledCatalog('litert', CURATED_LITERT_ENTRIES);

/** The bundled entries merged with the remote catalog. Read these, not CURATED_LITERT_ENTRIES. */
const getCuratedLiteRTEntries = () => withRemoteCatalog('litert', CURATED_LITERT_ENTRIES);
export const useCuratedLiteRTEntries = () => useWithRemoteCatalog('litert', CURATED_LITERT_ENTRIES);

// Rebuilt when the merged list changes (a remote catalog update).
let indexedEntries: readonly CuratedLiteRTEntry[] | null = null;
let curatedLiteRTIndex = new Map<string, CuratedLiteRTEntry>();

export function getCuratedLiteRTEntry(fileName: string | undefined): CuratedLiteRTEntry | undefined {
  if (!fileName) return undefined;
  const entries = getCuratedLiteRTEntries();
  if (entries !== indexedEntries) {
    indexedEntries = entries;
    curatedLiteRTIndex = new Map(entries.map(e => [e.fileName, e]));
  }
  return curatedLiteRTIndex.get(fileName);
}

/** Do not apply a catalog limit to an unrelated import with the same filename. */
export function getCuratedLiteRTContextLimit(model: DownloadedModel | undefined): number | null {
  if (model?.engine !== 'litert') return null;
  const entry = getCuratedLiteRTEntry(model.fileName);
  if (!entry || model.fileSize !== entry.sizeBytes) return null;
  const matches = model.origin
    ? model.origin.repoId === entry.hfRepoId
      && model.origin.revision === entry.commitHash
      && model.origin.path === entry.fileName
    : model.id === `${LITERT_PARENT_ID}/${entry.fileName}`;
  return matches ? entry.maxContextTokens ?? null : null;
}

/**
 * The SINGLE owner of "should downloading this curated LiteRT model warn on THIS
 * device, and with what copy?" — returns the entry's `confirmDownload` copy ONLY
 * when the file genuinely exceeds the device RAM budget, else null. Both the Models
 * tab and the onboarding screen call this so the decision can never diverge (the
 * `confirmDownload` field is warning DATA/copy, never a device-blind "always warn"
 * flag). `ramGB` is read at the caller from the device boundary
 * (hardwareService.getTotalMemoryGB).
 */
export function curatedLiteRTDownloadWarning(
  fileName: string | undefined,
  sizeBytes: number,
  ramGB: number,
): { title: string; message: string } | null {
  const entry = getCuratedLiteRTEntry(fileName);
  if (!entry?.confirmDownload) return null;
  // An iPhone keeps LiteRT weights in the mapped file, like a GGUF.
  if (!fileExceedsBudget(sizeBytes, ramGB, Platform.OS === 'ios' ? textModelBudget(ramGB) : undefined)) return null;
  return entry.confirmDownload;
}

export function buildCuratedLiteRTUrl(entry: CuratedLiteRTEntry): string {
  return `https://huggingface.co/${entry.hfRepoId}/resolve/${entry.commitHash}/${entry.fileName}?download=true`;
}

// ModelFile-shaped view of the curated registry, ready to feed the download
// pipeline. The registry is the single source of truth — both the ModelsScreen
// browser and the onboarding download screen build their cards from this.
export function buildCuratedLiteRTFiles(entries: readonly CuratedLiteRTEntry[] = getCuratedLiteRTEntries()): ModelFile[] {
  return entries.filter(e => e.offered !== false).map(e => ({
    name: e.fileName,
    size: e.sizeBytes,
    // Repurpose the quant chip slot as an engine label for curated LiteRT
    // entries. Llama files keep their real quant strings (Q4_K_M etc.); this
    // value never appears on a .gguf card. Mixed-precision is what the actual
    // weights use, but "LiteRT" is what's useful to the reader.
    quantization: 'LiteRT',
    downloadUrl: buildCuratedLiteRTUrl(e),
    liteRTVision: e.liteRTVision,
    liteRTAudio: e.liteRTAudio,
  }));
}

// Synthetic parent ModelInfo whose `files` are derived from the curated registry.
// Adding a new curated LiteRT model only requires updating the registry — this
// list, the display map above, and the download flow all pick it up automatically.
export const liteRTRecommendedModel = (entries: readonly CuratedLiteRTEntry[]): ModelInfo => ({
  id: LITERT_PARENT_ID,
  name: 'Gemma 4 LiteRT',
  author: 'google',
  description: 'Hardware-accelerated inference with vision support.',
  downloads: 0, likes: 0, tags: ['litert'], lastModified: '',
  modelType: 'vision',
  files: buildCuratedLiteRTFiles(entries),
});
