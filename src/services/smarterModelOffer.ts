import type { ModelEntry } from '@offgrid/models';
import { useAppStore } from '../stores/appStore';
import { runsInLiteRTService, type DownloadedModel } from '../types';
import { makeModelKey } from '../utils/modelKey';
import { phoneCatalog, pickRepo, smarterChatModel, type SmarterChatModel } from './devicePicks';
import { hardwareService } from './hardware';
import { chatModelChip } from './llmPlacement';
import { asBestVersion } from './modelVersions';

export interface SmarterOffer {
  /** The smarter model to offer, a download in the version this phone should get. Null when there is none. */
  choice: SmarterChatModel | null;
  /** A smarter one fits this phone, but only on its CPU while the person's chat models, or the one in use, go on the GPU or NPU. */
  tooSlow: boolean;
}

/** Only llama.cpp's own models go where the chat placement says: LiteRT has its own setting, and MLX is always on the GPU. */
const chipFor = (engine: string | undefined, path: string): Promise<{ onChip: boolean; lostIt: boolean }> =>
  runsInLiteRTService(engine)
    ? Promise.resolve({ onChip: engine === 'mlx' || useAppStore.getState().settings.liteRTBackend !== 'cpu', lostIt: false })
    : chatModelChip(path);

const chipForChoice = (choice: SmarterChatModel) => {
  if (choice.kind === 'use') return chipFor(choice.model.engine, choice.model.filePath);
  const { file } = choice.pick;
  return chipFor(file.name.toLowerCase().endsWith('.gguf') ? undefined : 'litert', makeModelKey(pickRepo(choice.pick), file.name));
};

/** The smarter model to offer on this phone: the shared choice (smarterChatModel), passing over each one that would lose its chip. */
export async function smarterModelOffer(
  current: DownloadedModel, downloaded: readonly DownloadedModel[], classifierModelId?: string | null,
): Promise<SmarterOffer> {
  let onPhone = downloaded;
  let catalog: readonly ModelEntry[] = phoneCatalog();
  let tooSlow = false;
  const currentOnChip = (await chipFor(current.engine, current.filePath)).onChip;
  for (;;) {
    const found = smarterChatModel(current, onPhone, hardwareService.getTotalMemoryGB(), { classifierModelId, catalog });
    if (!found) return { choice: null, tooSlow };
    const choice = found.kind === 'use' ? found : { ...found, pick: await asBestVersion(found.pick) };
    const chip = await chipForChoice(choice);
    if (!chip.lostIt && (chip.onChip || !currentOnChip)) return { choice, tooSlow };
    tooSlow = true;
    if (found.kind === 'use') onPhone = onPhone.filter(model => model.id !== found.model.id);
    else catalog = catalog.filter(entry => entry.id !== found.pick.model.id);
  }
}
