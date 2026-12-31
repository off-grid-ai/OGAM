/**
 * Whisper model catalog + transcription normalization.
 *
 * Extracted from whisperService.ts (behavior-neutral) so the service file stays
 * within the max-lines budget. whisperService re-exports these symbols, so every
 * existing `import { WHISPER_MODELS, cleanTranscription } from './whisperService'`
 * keeps working unchanged.
 */

import type { MobileWhisperCatalogModel } from '@offgrid/models';
import { registerBundledCatalog, withRemoteCatalog } from '../stores/modelCatalogStore';
import { transcriptionLanguages, type SpeechLanguage } from '@offgrid/speech';
import { isQwenAsrModelId, qwenAsrCardFor } from './qwenAsrModel';
import { isSystemRecognizer, SYSTEM_RECOGNIZER_CARD, systemRecognizerLanguages } from './systemRecognizer';

const GGML_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';

export const WHISPER_MODELS: MobileWhisperCatalogModel[] = [
  // ── English-only ──────────────────────────────────────────────────────────
  { id: 'tiny.en',   name: 'Tiny',   size: 75,   lang: 'en',    url: `${GGML_BASE}/ggml-tiny.en.bin`,   description: 'Fast, English only' },
  { id: 'base.en',   name: 'Base',   size: 142,  lang: 'en',    url: `${GGML_BASE}/ggml-base.en.bin`,   description: 'Better accuracy, English only' },
  { id: 'small.en',  name: 'Small',  size: 466,  lang: 'en',    url: `${GGML_BASE}/ggml-small.en.bin`,  description: 'High accuracy, English only' },
  { id: 'medium.en', name: 'Medium', size: 1500, lang: 'en',    url: `${GGML_BASE}/ggml-medium.en.bin`, description: 'Near human-level, English only, ~2 GB RAM' },
  // ── Multilingual ──────────────────────────────────────────────────────────
  { id: 'tiny',           name: 'Tiny',             size: 75,   lang: 'multi', url: `${GGML_BASE}/ggml-tiny.bin`,           description: 'Fast, 99 languages' },
  { id: 'base',           name: 'Base',             size: 142,  lang: 'multi', url: `${GGML_BASE}/ggml-base.bin`,           description: 'Better accuracy, 99 languages' },
  { id: 'small',          name: 'Small',            size: 466,  lang: 'multi', url: `${GGML_BASE}/ggml-small.bin`,          description: 'High accuracy, 99 languages' },
  { id: 'medium',         name: 'Medium',           size: 1500, lang: 'multi', url: `${GGML_BASE}/ggml-medium.bin`,         description: 'Near human-level, 99 languages, ~2 GB RAM' },
  { id: 'large-v3-turbo', name: 'Large v3 Turbo',  size: 1550, lang: 'multi', url: `${GGML_BASE}/ggml-large-v3-turbo.bin`, description: 'Fast + accurate, distilled large, 99 languages', publicScore: 91.25 },
  { id: 'large-v3',       name: 'Large v3',         size: 2952, lang: 'multi', url: `${GGML_BASE}/ggml-large-v3.bin`,       description: 'High quality, 99 languages, ~3 GB RAM', publicScore: 91.76 },
];
/** The name a person sees. The English-only and the 99-language builds share names ("Small"), so the
 *  English one says so; ids and files are unchanged (hand test 91: two "Small" rows disagreed). */
export function whisperDisplayName(model: { name: string; lang: 'en' | 'multi' }): string {
  return model.lang === 'en' && !/english/i.test(model.name) ? `${model.name} English` : model.name;
}

// The bundled fallback: read it merged with the remote catalog (withRemoteCatalog('transcription', …)).
registerBundledCatalog('transcription', WHISPER_MODELS);

/** A local transcription model by id: the phone's own, a Whisper model from `whisperModels`, else Qwen3-ASR. */
export function findTranscriptionModel(
  whisperModels: readonly MobileWhisperCatalogModel[],
  modelId: string | null | undefined,
): MobileWhisperCatalogModel | undefined {
  if (isSystemRecognizer(modelId)) return SYSTEM_RECOGNIZER_CARD;
  return whisperModels.find(model => model.id === modelId) ?? qwenAsrCardFor(modelId);
}

/** The languages this transcription model accepts. */
export function languagesForTranscriptionModel(modelId: string | null): readonly SpeechLanguage[] {
  if (isSystemRecognizer(modelId)) return systemRecognizerLanguages();
  return transcriptionLanguages(isQwenAsrModelId(modelId) ? 'qwen3-asr' : 'whisper', modelId);
}

/** The name a person knows a transcription model by: "Whisper Tiny (English)", "Qwen3 ASR 0.6B". */
export function transcriptionModelName(modelId: string): string {
  if (isSystemRecognizer(modelId)) return SYSTEM_RECOGNIZER_CARD.name;
  const asr = qwenAsrCardFor(modelId);
  if (asr) return asr.name;
  const whisper = withRemoteCatalog('transcription', WHISPER_MODELS).find(model => model.id === modelId);
  if (!whisper) return modelId;
  return `Whisper ${whisper.name}${whisper.lang === 'en' ? ' (English)' : ''}`;
}

/** Qwen3-ASR's KV cache and compute buffers beside its weights (4096-token context). */
const QWEN_ASR_RUNTIME_MB = 512;

/** What a resident transcription model holds in memory, for the residency budget. */
export function transcriptionResidentSizeMB(modelId: string): number {
  if (isSystemRecognizer(modelId)) return 0; // it runs in the phone's own process
  const asr = qwenAsrCardFor(modelId);
  if (asr) return asr.size + QWEN_ASR_RUNTIME_MB;
  return withRemoteCatalog('transcription', WHISPER_MODELS).find(model => model.id === modelId)?.size ?? 200;
}

/** What was said, without the marks a speech model writes for silence and noise. The rule is OGAI-E's. */
export { cleanTranscript as cleanTranscription } from '@ogai/react-native';

/** What the person reads when a recording holds no words. */
export const NOTHING_HEARD = "Didn't hear anything, try again";
