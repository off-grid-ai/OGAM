import { effectiveCacheType } from '../../services/llmHelpers';
import { useAppStore } from '../../stores';
import { runsInLiteRTService } from '../../types';

/**
 * Whether live settings differ from what the loaded model was loaded with.
 * A field only counts as changed when the load snapshot captured it.
 */
export function computePendingSettings(
  engine: string | undefined,
  settings: Record<string, unknown>,
  loadedSettings: Record<string, unknown> | null | undefined,
): boolean {
  if (!loadedSettings) return false;
  const changed = (live: unknown, loaded: unknown) =>
    loaded !== undefined && live !== loaded;

  if (runsInLiteRTService(engine)) {
    const liveTokens = (settings.liteRTMaxTokens as number | undefined) ?? 4096;
    const loadedTokens =
      (loadedSettings.liteRTMaxTokens as number | undefined) ?? 4096;
    return (
      changed(settings.liteRTBackend, loadedSettings.liteRTBackend) ||
      ((loadedSettings.liteRTMaxTokens !== undefined ||
        loadedSettings.liteRTBackend !== undefined) &&
        liveTokens !== loadedTokens)
    );
  }

  const effectiveLiveCache = effectiveCacheType(
    settings.inferenceBackend as string | undefined,
    settings.cacheType as string | undefined,
  );
  const effectiveLoadedCache = effectiveCacheType(
    loadedSettings.inferenceBackend as string | undefined,
    loadedSettings.cacheType as string | undefined,
  );
  return (
    changed(settings.nThreads, loadedSettings.nThreads) ||
    changed(settings.nBatch, loadedSettings.nBatch) ||
    changed(settings.contextLength, loadedSettings.contextLength) ||
    changed(settings.enableGpu, loadedSettings.enableGpu) ||
    changed(settings.inferenceBackend, loadedSettings.inferenceBackend) ||
    changed(settings.gpuLayers, loadedSettings.gpuLayers) ||
    changed(settings.flashAttn, loadedSettings.flashAttn) ||
    changed(settings.speculativeDecoding, loadedSettings.speculativeDecoding) ||
    (!!settings.speculativeDecoding && changed(settings.speculativeMode, loadedSettings.speculativeMode)) ||
    changed(settings.speculativeDraftMax, loadedSettings.speculativeDraftMax) ||
    (loadedSettings.cacheType !== undefined &&
      effectiveLiveCache !== effectiveLoadedCache)
  );
}

/**
 * Whether the loaded model still runs on settings from before a change, read live. The next turn
 * reloads it first: each of these settings says "Reloads the model", and a reply on the old chip
 * looked like the new one had refused it.
 */
export function loadedWithOldSettings(model: { engine?: string }): boolean {
  const { settings, loadedSettings } = useAppStore.getState();
  return computePendingSettings(model.engine, settings, loadedSettings);
}
