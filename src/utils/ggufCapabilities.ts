/**
 * What a model that is picked but not loaded can do. A model loads on the first message, and until then the loaded
 * engine has nothing to say: a just-picked Gemma 4 showed no Tools or Thinking settings (device, 2026-07-13). Once it
 * is loaded, the engine's own answer counts (engines.ts).
 *
 * Tools and thinking are OGAI-E's to tell (expectedAbilities): by the template in the file, or by the name until the
 * file is here and read. Seeing photos is a fact about the files: a downloaded projector.
 */
import { expectedAbilities } from '@ogai/react-native';
import { knownModelHeader } from '../services/modelHeader';
import { isLiteRTModel, type DownloadedModel } from '../types';

export interface PredictedGgufCapabilities {
  tools: boolean;
  thinking: boolean;
  vision: boolean;
}

export function predictGgufCapabilities(
  model: { id?: string; name?: string; fileName?: string; filePath?: string; mmProjPath?: string; reasoning?: boolean } | null | undefined,
): PredictedGgufCapabilities {
  if (!model) return { tools: false, thinking: false, vision: false };
  const { tools, thinking } = expectedAbilities({
    names: [model.id, model.name, model.fileName],
    template: knownModelHeader(model.filePath)?.['tokenizer.chat_template'],
  });
  return { tools, thinking: thinking && model.reasoning !== false, vision: !!model.mmProjPath };
}

/** The same prediction for a downloaded model on either engine. A LiteRT build carries its picture
 *  reader inside the one file, so its own flag says whether it sees; tools and thinking go by family. */
export function predictModelCapabilities(model: DownloadedModel): PredictedGgufCapabilities {
  const predicted = predictGgufCapabilities(model);
  return isLiteRTModel(model) ? { ...predicted, vision: model.liteRTVision } : predicted;
}
