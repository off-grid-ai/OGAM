import type { ModelEntry } from '@offgrid/models';
import { runsInLiteRTService, type DownloadedModel } from '../types';
import { makeModelKey } from '../utils/modelKey';
import { phoneCatalog, pickRepo, smarterChatModel, type SmarterChatModel } from './devicePicks';
import { hardwareService } from './hardware';
import { losesItsChip } from './llmPlacement';
import { asBestVersion } from './modelVersions';

export interface SmarterOffer {
  /** The smarter model to offer, a download in the version this phone should get. Null when there is none. */
  choice: SmarterChatModel | null;
  /** A smarter one fits this phone, but only on its CPU while the person's chat models go on the GPU or NPU. */
  tooSlow: boolean;
}

/** Only llama.cpp's own models go where the chat placement says: LiteRT and MLX bring their own. */
const keptOffChip = async (choice: SmarterChatModel): Promise<boolean> => {
  if (choice.kind === 'use') return !runsInLiteRTService(choice.model.engine) && losesItsChip(choice.model.filePath);
  const { file } = choice.pick;
  return file.name.toLowerCase().endsWith('.gguf') && losesItsChip(makeModelKey(pickRepo(choice.pick), file.name));
};

/** The smarter model to offer on this phone: the shared choice (smarterChatModel), passing over each one that would lose its chip. */
export async function smarterModelOffer(
  current: DownloadedModel, downloaded: readonly DownloadedModel[], classifierModelId?: string | null,
): Promise<SmarterOffer> {
  let onPhone = downloaded;
  let catalog: readonly ModelEntry[] = phoneCatalog();
  let tooSlow = false;
  for (;;) {
    const found = smarterChatModel(current, onPhone, hardwareService.getTotalMemoryGB(), { classifierModelId, catalog });
    if (!found) return { choice: null, tooSlow };
    const choice = found.kind === 'use' ? found : { ...found, pick: await asBestVersion(found.pick) };
    if (!(await keptOffChip(choice))) return { choice, tooSlow };
    tooSlow = true;
    if (found.kind === 'use') onPhone = onPhone.filter(model => model.id !== found.model.id);
    else catalog = catalog.filter(entry => entry.id !== found.pick.model.id);
  }
}
