/**
 * The one-tap way forward when memory refuses a chat model: use a smaller chat model already on the
 * phone, or get the starter. The memory sheet shows it first, beside "Choose another model" and
 * "Load Anyway", so a refusal is never a dead end for a person who does not know which model fits.
 */
import { useAppStore } from '../stores/appStore';
import { useDownloadStore } from '../stores/downloadStore';
import { formatBytes } from '../utils/formatBytes';
import { activeModelService } from './activeModelService';
import type { ArrivingChatModel } from './arrivingChatModel';
import { pickRepo, smallerChatModel, type DevicePick } from './devicePicks';
import { hardwareService } from './hardware';
import { asBestVersion } from './modelVersions';
import { startModelDownload, type StartModelDownloadOpts } from './startModelDownload';

export interface SmallerModelAction {
  label: string;
  onPress: () => void;
}

/**
 * The smaller-model button for a refused chat model, or undefined when none is smaller.
 * `onUse` runs after a model on the phone is chosen in its place (load it and send the waiting turn).
 * A starter that must download first replaces the selection: the chat then shows it on its way, and
 * a message sent meanwhile waits for it (arrivingChatModel).
 */
export function smallerModelAction(refusedModelId: string, onUse: () => void): SmallerModelAction | undefined {
  const app = useAppStore.getState();
  const refused = app.downloadedModels.find(model => model.id === refusedModelId);
  if (!refused) return undefined;
  const choice = smallerChatModel(refused, app.downloadedModels, hardwareService.getTotalMemoryGB(), {
    classifierModelId: app.settings.classifierModelId,
  });
  if (!choice) return undefined;
  if (choice.kind === 'use') {
    return {
      label: `Use ${choice.model.name}`,
      onPress: () => {
        activeModelService.selectTextModel(choice.model.id);
        onUse();
      },
    };
  }
  // The refused model stays on the phone; only the selection moves to the one on its way.
  return getPick(
    choice.pick,
    { onRegistered: model => activeModelService.selectTextModel(model.id) },
    () => activeModelService.unloadTextModel(false),
  );
}

function getPick(pick: DevicePick, chosen: StartModelDownloadOpts, before: () => Promise<unknown> = async () => undefined): SmallerModelAction {
  return {
    label: `Get ${pick.model.name} (${formatBytes(pick.sizeBytes)})`,
    onPress: () => {
      before()
        .then(() => asBestVersion(pick))
        .then(best => startModelDownload(pickRepo(best), best.file, chosen))
        .catch(() => undefined);
    },
  };
}

/**
 * The smaller-model button for a first chat model the phone has no room for, or undefined when none is
 * smaller. The chat then shows the smaller one on its way, and what waited for the first waits for it.
 */
export function smallerArrivingModelAction(model: ArrivingChatModel): SmallerModelAction | undefined {
  const entry = useDownloadStore.getState().downloads[model.key];
  if (!model.noSpace || !entry) return undefined;
  const app = useAppStore.getState();
  const refused = { id: model.key, fileSize: Math.max(entry.totalBytes, entry.combinedTotalBytes) };
  const choice = smallerChatModel(refused, app.downloadedModels, hardwareService.getTotalMemoryGB(), {
    classifierModelId: app.settings.classifierModelId,
  });
  if (!choice) return undefined;
  // Chosen on arrival only when nothing is: a model picked while it downloads stays the chat model. It is the
  // one asked for, so an older last-used model does not come before it.
  if (choice.kind === 'download') {
    return getPick(choice.pick, {
      onRegistered: got => { if (useAppStore.getState().activeModelId === null) activeModelService.selectTextModel(got.id); },
    });
  }
  return { label: `Use ${choice.model.name}`, onPress: () => activeModelService.selectTextModel(choice.model.id) };
}
