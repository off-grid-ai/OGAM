/**
 * The step up from a small chat model, live. A new person starts on a tiny model so their first answer comes fast;
 * this is what moves them on: which smarter model their phone runs, whether it is here or on its way, and the taps
 * that get it. The card, the photo offer and the line under a reply all read it, so they always agree.
 */
import { useCallback, useEffect, useState } from 'react';
import { givesGoodAnswers, type HelperLevel } from '@offgrid/models';
import type { DownloadedModel } from '../types';
import { useAppStore } from '../stores/appStore';
import { useDownloadStore } from '../stores/downloadStore';
import { activeModelService } from '../services/activeModelService';
import { downloadedModelStory, pickRepo } from '../services/devicePicks';
import { smarterModelOffer, type SmarterOffer } from '../services/smarterModelOffer';
import { modelDownloadService } from '../services/modelDownloadService';
import { uniformDownloadId } from '../services/modelDownloadService/uniformId';
import { startModelDownload } from '../services/startModelDownload';
import { getUserFacingDownloadMessage } from '../utils/downloadErrors';
import logger from '../utils/logger';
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
  /** A smarter one was passed over: it fits, but only on the CPU, where it is too slow. */
  tooSlow: boolean;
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
  // Where a model runs depends on these too.
  const { enableGpu, gpuLayers, inferenceBackend, liteRTBackend } = useAppStore(s => s.settings);
  const measuredChips = useAppStore(s => s.measuredChips);
  const [offer, setOffer] = useState<SmarterOffer & { forModel: string } | null>(null);
  useEffect(() => {
    if (!current || !small) return undefined;
    let left = false;
    smarterModelOffer(current, downloadedModels, classifierModelId)
      .then(found => { if (!left) setOffer({ ...found, forModel: current.id }); })
      .catch(error => logger.warn('[SmarterModel] nothing to offer', error));
    return () => { left = true; };
  }, [current, small, downloadedModels, classifierModelId, enableGpu, gpuLayers, inferenceBackend, liteRTBackend, measuredChips]);
  const known = offer && offer.forModel === current?.id ? offer : null;
  const choice = known?.choice;
  const pick = choice?.kind === 'download' ? choice.pick : null;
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

  if (!current || !small || !level || !known) return null;
  let step: SmarterStep;
  if (choice?.kind === 'use') step = { kind: 'ready', name: choice.model.name, modelId: choice.model.id };
  else if (!pick) step = { kind: 'elsewhere' };
  else if (row && row.status !== 'completed' && row.status !== 'cancelled') {
    step = {
      kind: 'coming', name: pick.model.name, percent: Math.round(Math.min(1, Math.max(0, row.progress ?? 0)) * 100),
      failed: row.status === 'failed' ? getUserFacingDownloadMessage(row.errorMessage, row.errorCode) : null, paused: row.status === 'paused',
    };
  } else step = { kind: 'get', name: pick.model.name, sizeBytes: pick.sizeBytes, goodAnswers: givesGoodAnswers(pick.model.id) !== false };
  return { current: { name: current.name, level }, step, tooSlow: known.tooSlow, get, retry, use };
}
