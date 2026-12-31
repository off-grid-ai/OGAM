/**
 * The chat model on its way: the first chat model while it downloads, with no other chat model chosen.
 *
 * Half the people who started their first download left before it finished (PostHog, 2026-11-19):
 * the chat stayed shut until the model was on the phone. The model on its way counts as the chat
 * model, so the chat opens at once. A message sent before it arrives waits in the chat's queue and
 * goes when the model arrives: the download chooses it then (startModelDownload), and the chat drains
 * what waited for it.
 */
import { useMemo } from 'react';
import { t } from '@offgrid/i18n';
import type { DownloadedModel } from '../types';
import type { DownloadEntry, DownloadStatus } from '../utils/downloadStatus';
import { useDownloadStore } from '../stores/downloadStore';
import { useAppStore } from '../stores/appStore';
import { activeModelService } from './activeModelService';
import { BUNDLED_ROW_PREFIX, WAITS_FOR_WIFI } from './bundledModel/model';
import { isClassifierModel } from './classifierModel';
import { modelDownloadService } from './modelDownloadService';
import { uniformDownloadId } from './modelDownloadService/uniformId';
import { downloadWaitMessage, getUserFacingDownloadMessage } from '../utils/downloadErrors';
import { chatModelName } from '../utils/modelHelpers';

export interface ArrivingChatModel {
  /** The download's model key, which its controls route on. */
  key: string;
  modelId: string;
  /** The name a person knows the model by, never its file name. */
  name: string;
  /** 0..1 */
  progress: number;
  /** The download stopped with an error: it needs Retry before it can arrive. */
  failed: boolean;
  /** It stopped because the phone has no room: what it needs and what is free, in words. */
  noSpace?: string;
  /** The download stands still until the phone has this, then carries on by itself. */
  waitsFor?: 'internet' | 'wifi' | 'server';
  /** The person paused the download: it arrives once they resume it. */
  paused: boolean;
  /** It has not started and waits for a tap: how much it downloads. */
  heldBytes?: number;
}

/** The codes of a download the phone has no room for: the downloader's own, and Play's for a model pack. */
const NO_ROOM: ReadonlySet<string | undefined> = new Set(['disk_full', 'pack_storage']);

/** Statuses after which the model will not arrive on its own. A failed download can still be retried. */
const GONE: ReadonlySet<DownloadStatus> = new Set(['completed', 'cancelled']);

/**
 * The rule: with no chat model chosen, the chat model download in flight (the newest one, a running
 * one before a failed one). Null when a chat model is chosen or none is on its way.
 */
export function arrivingChatModel(
  downloads: Readonly<Record<string, DownloadEntry>>,
  activeModelId: string | null,
  classifierModelId?: string | null,
): ArrivingChatModel | null {
  if (activeModelId !== null) return null;
  const candidates = Object.values(downloads)
    .filter(entry => entry.modelType === 'text' && !GONE.has(entry.status)
      && !isClassifierModel(entry.modelId, classifierModelId))
    .sort((a, b) => Number(a.status === 'failed') - Number(b.status === 'failed') || b.createdAt - a.createdAt);
  const entry = candidates[0];
  if (!entry) return null;
  return {
    key: entry.modelKey,
    modelId: entry.modelId,
    name: chatModelName({ id: entry.modelId, fileName: entry.fileName }),
    progress: Math.min(1, Math.max(0, entry.progress ?? 0)),
    failed: entry.status === 'failed',
    ...(entry.status === 'failed' && NO_ROOM.has(entry.errorCode)
      ? { noSpace: entry.errorMessage || getUserFacingDownloadMessage(undefined, 'disk_full') } : {}),
    ...(entry.status === 'waiting_for_network'
      ? { waitsFor: entry.errorCode === WAITS_FOR_WIFI ? 'wifi' as const : 'internet' as const } : {}),
    ...(entry.status === 'retrying' ? { waitsFor: 'server' as const } : {}),
    paused: entry.status === 'paused',
    ...(entry.status === 'paused' && entry.downloadId.startsWith(BUNDLED_ROW_PREFIX)
      ? { heldBytes: entry.combinedTotalBytes } : {}),
  };
}

/** What the person is told while the model on its way stands still, in setup and in the chat. */
export function waitingForConnection(model: ArrivingChatModel): string | null {
  if (!model.waitsFor) return null;
  if (model.waitsFor === 'wifi') return t('Waiting for Wi-Fi. It carries on by itself.');
  return downloadWaitMessage(model.waitsFor === 'server' ? 'retrying' : 'waiting_for_network');
}

/** The chat model on its way, now. */
export function currentArrivingChatModel(): ArrivingChatModel | null {
  const app = useAppStore.getState();
  return arrivingChatModel(useDownloadStore.getState().downloads, app.activeModelId, app.settings.classifierModelId);
}

/** The chat model on its way, live. */
export function useArrivingChatModel(): ArrivingChatModel | null {
  const downloads = useDownloadStore(s => s.downloads);
  const activeModelId = useAppStore(s => s.activeModelId);
  const classifierModelId = useAppStore(s => s.settings.classifierModelId);
  return useMemo(
    () => arrivingChatModel(downloads, activeModelId, classifierModelId),
    [downloads, activeModelId, classifierModelId],
  );
}

/** What a person has as a chat model before setup downloads one. */
export interface ChatModelOnHand {
  /** The name a person knows it by; null for a chosen model this list does not hold. */
  name: string | null;
  /** On its way (a bundled model pack, a download started earlier) rather than on the phone. */
  arriving: boolean;
}

interface OnHandState {
  activeModelId: string | null;
  downloadedModels: readonly DownloadedModel[];
  lastTextModelId: string | null;
  classifierModelId?: string | null;
}

/** The chat model on the phone that is chosen when none is: the last pick if still here, else the first. */
function chatModelToChoose(app: OnHandState): DownloadedModel | undefined {
  const chatModels = app.downloadedModels.filter(model => !isClassifierModel(model.id, app.classifierModelId));
  return chatModels.find(item => item.id === app.lastTextModelId) ?? chatModels[0];
}

/**
 * The rule: the chat model already on hand, chosen, on its way or on the phone, in that order. Null
 * when there is none, so setup offers a download. It chooses nothing (takeChatModelOnHand does).
 */
export function chatModelOnHand(
  downloads: Readonly<Record<string, DownloadEntry>>,
  app: OnHandState,
): ChatModelOnHand | null {
  if (app.activeModelId !== null) {
    return { name: app.downloadedModels.find(model => model.id === app.activeModelId)?.name ?? null, arriving: false };
  }
  const arriving = arrivingChatModel(downloads, null, app.classifierModelId);
  if (arriving) return { name: arriving.name, arriving: true };
  const model = chatModelToChoose(app);
  return model ? { name: model.name, arriving: false } : null;
}

/** The chat model on hand, live. */
export function useChatModelOnHand(): ChatModelOnHand | null {
  const downloads = useDownloadStore(s => s.downloads);
  const activeModelId = useAppStore(s => s.activeModelId);
  const downloadedModels = useAppStore(s => s.downloadedModels);
  const lastTextModelId = useAppStore(s => s.lastTextModelId);
  const classifierModelId = useAppStore(s => s.settings.classifierModelId);
  return useMemo(
    () => chatModelOnHand(downloads, { activeModelId, downloadedModels, lastTextModelId, classifierModelId }),
    [downloads, activeModelId, downloadedModels, lastTextModelId, classifierModelId],
  );
}

/**
 * A chat model is already on hand: chosen, on the phone, or on its way (a bundled model pack, or a
 * download started earlier). With none chosen, the one on the phone is chosen: the last pick when it
 * is still here, else the first chat model. Setup's Start chatting then opens the chat for it, rather
 * than download a second model. One that waits for a tap starts: this is the tap.
 */
export function takeChatModelOnHand(): boolean {
  const app = useAppStore.getState();
  const arriving = currentArrivingChatModel();
  if (app.activeModelId === null && arriving?.heldBytes) retryArrivingChatModel(arriving).catch(() => undefined);
  if (app.activeModelId !== null || arriving) return true;
  const model = chatModelToChoose({ ...app, classifierModelId: app.settings.classifierModelId });
  if (!model) return false;
  activeModelService.selectTextModel(model.id);
  return true;
}

/** Start a stopped download of the chat model on its way again. */
export function retryArrivingChatModel(model: ArrivingChatModel): Promise<void> {
  return modelDownloadService.retry(uniformDownloadId('text', model.key));
}

/**
 * What the chat does with messages that wait for the first chat model:
 *  - 'send' once a chat model is chosen (the download chose it on arrival),
 *  - 'pick' when the download is gone with no model (cancelled or removed): they stay in the queue,
 *    which asks for a model, and go once the person picks one,
 *  - 'wait' while the model is on its way.
 */
export function waitingMessagesStep(
  waiting: boolean,
  hasChatModel: boolean,
  arriving: ArrivingChatModel | null,
): 'send' | 'pick' | 'wait' | 'none' {
  if (!waiting) return 'none';
  if (hasChatModel) return 'send';
  return arriving ? 'wait' : 'pick';
}
