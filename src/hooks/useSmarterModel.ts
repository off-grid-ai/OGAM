/**
 * The step up from a small chat model, live. A new person starts on a tiny model so their first answer comes fast;
 * this is what moves them on: which smarter model their phone runs, whether it is here or on its way, and the taps
 * that get it. The card, the photo offer and the line under a reply all read it, so they always agree.
 */
import { useCallback, useMemo } from 'react';
import { givesGoodAnswers, type HelperLevel } from '@offgrid/models';
import type { DownloadedModel } from '../types';
import { useAppStore } from '../stores/appStore';
import { useDownloadStore } from '../stores/downloadStore';
import { activeModelService } from '../services/activeModelService';
import { downloadedModelStory, pickRepo, smarterChatModel } from '../services/devicePicks';
import { useBestVersions } from '../services/modelVersions';
import { hardwareService } from '../services/hardware';
import { modelDownloadService } from '../services/modelDownloadService';
import { uniformDownloadId } from '../services/modelDownloadService/uniformId';
import { startModelDownload } from '../services/startModelDownload';
import { getUserFacingDownloadMessage } from '../utils/downloadErrors';
import { makeModelKey } from '../utils/modelKey';

type SmarterStep =
  /** On the phone: one tap switches to it. */
  | { kind: 'ready'; name: string; modelId: string }
  /** Not here yet. */
  | { kind: 'get'; name: string; sizeBytes: number; /** False when small models are all this phone has room for. */ goodAnswers: boolean }
  | { kind: 'coming'; name: string; percent: number; /** Why it stopped, in the app's own words. */ failed: string | null; paused: boolean }
  /** The phone runs nothing smarter: their computer or Boost does. */
  | { kind: 'elsewhere' };

export interface SmarterModel {
  /** The chat model in use now. */
  current: { name: string; level: HelperLevel };
  step: SmarterStep;
  get: () => void;
  retry: () => void;
  /** Make it the chat model. Returns its id. */
  use: () => string | null;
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
  const [pick = null] = useBestVersions(useMemo(() => (choice?.kind === 'download' ? [choice.pick] : []), [choice]));
  const key = pick ? makeModelKey(pickRepo(pick), pick.file.name) : '';
  const row = useDownloadStore(s => s.downloads[key]);

  const get = useCallback(() => {
    if (pick) startModelDownload(pickRepo(pick), pick.file).catch(() => undefined);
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
      failed: row.status === 'failed' ? getUserFacingDownloadMessage(row.errorMessage, row.errorCode) : null, paused: row.status === 'paused',
    };
  } else step = { kind: 'get', name: pick.model.name, sizeBytes: pick.sizeBytes, goodAnswers: givesGoodAnswers(pick.model.id) !== false };
  return { current: { name: current.name, level }, step, get, retry, use };
}
