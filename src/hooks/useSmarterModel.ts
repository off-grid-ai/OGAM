/**
 * The step up from a small chat model, live. A new person starts on a tiny model so their first answer comes fast;
 * this is what moves them on: which smarter model their phone runs, whether it is here or on its way, and the taps
 * that get it. The card, the photo offer and the line under a reply all read it, so they always agree.
 */
import { useCallback, useMemo } from 'react';
import type { HelperLevel } from '@offgrid/models';
import type { DownloadedModel } from '../types';
import { useAppStore } from '../stores/appStore';
import { useDownloadStore } from '../stores/downloadStore';
import { activeModelService } from '../services/activeModelService';
import { downloadedModelStory, smarterChatModel, type DevicePick } from '../services/devicePicks';
import { hardwareService } from '../services/hardware';
import { modelDownloadService } from '../services/modelDownloadService';
import { uniformDownloadId } from '../services/modelDownloadService/uniformId';
import { startModelDownload } from '../services/startModelDownload';
import { getUserFacingDownloadMessage } from '../utils/downloadErrors';
import { makeModelKey } from '../utils/modelKey';

export type SmarterStep =
  /** On the phone: one tap switches to it. */
  | { kind: 'ready'; name: string; modelId: string }
  /** Not here yet. */
  | { kind: 'get'; name: string; sizeBytes: number }
  | { kind: 'coming'; name: string; percent: number; /** Why it stopped, in the app's own words. */ failed: string | null; paused: boolean; wifiOnly: boolean }
  /** The phone runs nothing smarter: their computer or Boost does. */
  | { kind: 'elsewhere' };

export interface SmarterModel {
  /** The chat model in use now. */
  current: { name: string; level: HelperLevel };
  step: SmarterStep;
  /** Download it, on Wi-Fi unless the person says otherwise. */
  get: (anyNetwork?: boolean) => void;
  retry: () => void;
  /** Make it the chat model. Returns its id. */
  use: () => string | null;
}

const isWifiOnly = (metadataJson?: string): boolean => {
  try { return !!metadataJson && JSON.parse(metadataJson).wifiOnly === true; } catch { return false; }
};

async function download(pick: DevicePick, anyNetwork: boolean): Promise<void> {
  const key = makeModelKey(pick.model.id, pick.file.name);
  // Waiting for Wi-Fi, and they'd rather have it now: the held download makes way for one on any network.
  if (anyNetwork && useDownloadStore.getState().downloads[key]) await modelDownloadService.cancel(uniformDownloadId('text', key));
  await startModelDownload(pick.model.id, anyNetwork ? pick.file : { ...pick.file, wifiOnly: true });
}

/** Null for a remote model, for one we can't speak for, and for one that is already strong. */
export function useSmarterModel(current: DownloadedModel | null | undefined, isRemote: boolean): SmarterModel | null {
  const downloadedModels = useAppStore(s => s.downloadedModels);
  const classifierModelId = useAppStore(s => s.settings.classifierModelId);
  const { level } = current && !isRemote ? downloadedModelStory(current) : { level: undefined };
  const small = level === 'quick' || level === 'everyday';
  const choice = useMemo(
    () => (current && small ? smarterChatModel(current, downloadedModels, hardwareService.getTotalMemoryGB(), { classifierModelId }) : null),
    [current, small, downloadedModels, classifierModelId],
  );
  const pick = choice?.kind === 'download' ? choice.pick : null;
  const key = pick ? makeModelKey(pick.model.id, pick.file.name) : '';
  const row = useDownloadStore(s => s.downloads[key]);

  const get = useCallback((anyNetwork = false) => {
    if (pick) download(pick, anyNetwork).catch(() => undefined);
  }, [pick]);
  const retry = useCallback(() => { modelDownloadService.retry(uniformDownloadId('text', key)).catch(() => undefined); }, [key]);
  const use = useCallback(() => {
    if (choice?.kind !== 'use') return null;
    activeModelService.selectTextModel(choice.model.id);
    return choice.model.id;
  }, [choice]);

  if (!current || !small || !level) return null;
  let step: SmarterStep;
  if (choice?.kind === 'use') step = { kind: 'ready', name: choice.model.name, modelId: choice.model.id };
  else if (!pick) step = { kind: 'elsewhere' };
  else if (row && row.status !== 'completed' && row.status !== 'cancelled') {
    step = {
      kind: 'coming', name: pick.model.name, percent: Math.round(Math.min(1, Math.max(0, row.progress ?? 0)) * 100),
      failed: row.status === 'failed' ? getUserFacingDownloadMessage(row.errorMessage, row.errorCode) : null, paused: row.status === 'paused', wifiOnly: isWifiOnly(row.metadataJson),
    };
  } else step = { kind: 'get', name: pick.model.name, sizeBytes: pick.sizeBytes };
  return { current: { name: current.name, level }, step, get, retry, use };
}
