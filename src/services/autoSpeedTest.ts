import { AppState, Platform } from 'react-native';
import { create } from 'zustand';
import logger from '../utils/logger';
import { INFERENCE_BACKENDS, runsInLiteRTService } from '../types';
import { videoSeam } from '../bootstrap/videoSeam';
import { useAppStore } from '../stores/appStore';
import { isActiveStatus, useDownloadStore } from '../stores/downloadStore';
import { estimateTextModelMemoryMB } from './activeModelService/memory';
import { applyFastestSettings, backendsToMeasure } from './fastestSettings';
import { generationService } from './generationService';
import { imageGenerationService } from './imageGenerationService';
import { modelResidencyManager } from './modelResidency';

/**
 * "Use fastest settings", run by the app itself: after a chat model arrives, and once after an update for
 * the model already chosen. It never competes with the person. It waits until nothing else is running, and
 * stops the moment anything else needs a model or the app leaves the screen; the next launch tries again.
 */

/** Nothing may have been running for this long before a test starts. */
const QUIET_MS = 20_000;

/** The model being tested now, for the line on its row. */
export const useAutoSpeedTest = create<{ modelId: string | null }>(() => ({ modelId: null }));

/** Whether the person picked where text models run. A saved CPU is also the default, so only a tap tells them apart. */
function hardwareWasPicked(): boolean {
  const { textHardwarePicked, settings, speedBenchmarkBackend } = useAppStore.getState();
  return textHardwarePicked || settings.inferenceBackend !== (speedBenchmarkBackend ?? INFERENCE_BACKENDS.CPU);
}

/** The chosen chat model, when it is one this phone should still measure. */
function modelToTest() {
  const { downloadedModels, activeModelId, measuredChips } = useAppStore.getState();
  const model = downloadedModels.find(item => item.id === activeModelId);
  if (!model || runsInLiteRTService(model.engine) || measuredChips[model.id] || hardwareWasPicked()) return null;
  return model;
}

const somethingRuns = (): boolean =>
  AppState.currentState !== 'active' ||
  generationService.getState().isGenerating ||
  imageGenerationService.getState().isGenerating ||
  videoSeam.isBusy() ||
  Object.values(useDownloadStore.getState().downloads).some(item => isActiveStatus(item.status));

/** Resolves once nothing has run for that long. */
async function untilQuiet(quietMs: number): Promise<void> {
  let quietSince = Date.now();
  while (Date.now() - quietSince < quietMs) {
    await new Promise<void>(resolve => { setTimeout(resolve, Math.min(1000, quietMs)); });
    if (somethingRuns()) quietSince = Date.now();
  }
}

async function run(quietMs: number): Promise<void> {
  await untilQuiet(quietMs);
  const model = modelToTest();
  if (!model || (await backendsToMeasure()).length < 2) return;
  if (!modelResidencyManager.hasSessionOverride(model.id)
    && !modelResidencyManager.canLoadWithoutEviction({ key: 'text', sizeMB: await estimateTextModelMemoryMB(model) })) {
    logger.log('[SPEED] automatic test skipped: not enough free memory');
    return;
  }
  if (somethingRuns()) return;
  const abort = new AbortController();
  const stop = (why: string) => {
    if (abort.signal.aborted) return;
    logger.log(`[SPEED] automatic test stopped: ${why}`);
    abort.abort();
  };
  const stops = [
    generationService.subscribe(state => { if (state.isGenerating) stop('a message was sent'); }),
    imageGenerationService.subscribe(state => { if (state.isGenerating) stop('a picture was started'); }),
    videoSeam.subscribe(() => { if (videoSeam.isBusy()) stop('a clip was started'); }),
  ];
  const appState = AppState.addEventListener('change', state => { if (state !== 'active') stop('the app left the screen'); });
  useAutoSpeedTest.setState({ modelId: model.id });
  logger.log(`[SPEED] automatic test started: ${model.id}`);
  try {
    await applyFastestSettings({ modelPath: model.filePath, signal: abort.signal, automatic: { onWanted: () => stop('something else needs a model') } });
  } finally {
    useAutoSpeedTest.setState({ modelId: null });
    stops.forEach(end => end());
    appState.remove();
  }
}

let running: Promise<void> | null = null;

function requestTest(quietMs: number): void {
  if (running) return;
  running = run(quietMs)
    .catch(error => logger.warn('[SPEED] automatic test failed:', error))
    .finally(() => { running = null; });
}

/** At start-up, then each time a model arrives. Returns the way to stop listening. */
export function startAutoSpeedTest(quietMs = QUIET_MS): () => void {
  // An iPhone runs text models in one place only, Metal: there is nothing to compare.
  if (Platform.OS !== 'android') return () => undefined;
  requestTest(quietMs);
  return useAppStore.subscribe((state, before) => {
    if (state.downloadedModels.length > before.downloadedModels.length) requestTest(quietMs);
  });
}
