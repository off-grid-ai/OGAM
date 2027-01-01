import { OLD_DEFAULT_IMAGE_STEPS } from '../utils/imageGenAdvice';

// One-time migrations for the persisted app store.
//
// Every function here repairs state written by an OLDER build, and each is idempotent: once a value
// no longer matches the shape it is looking for, it does nothing. `DEFAULT_SETTINGS` is passed IN
// rather than imported, so the store owns its defaults and this module stays a pure transform of
// whatever it is handed. It names no store type either, so nothing here imports the store back.

/** Only the settings fields these repairs actually read. The store's own type is a superset. */
interface PersistedSettings {
  contextLength: number;
  maxTokens: number;
  liteRTMaxTokens: number;
  [key: string]: unknown;
}

interface PersistedStateMigrationContext {
  defaultSettings: PersistedSettings;
  documentsPath?: string;
}
import { Platform } from 'react-native';
import { parseFeatureSwitches, parseStampedFeatureSwitches, type SwitchableFeature } from '@offgrid/features';
import { withoutReasoning } from '../utils/messageContent';
import { INFERENCE_BACKENDS } from '../types';

function migrateEnabledTools(merged: any): void {
  if (
    merged.settings?.enabledTools &&
    !merged.settings.enabledTools.includes('search_knowledge_base')
  ) {
    merged.settings = {
      ...merged.settings,
      enabledTools: [...merged.settings.enabledTools, 'search_knowledge_base'],
    };
  }
}

/** Once: an install from before the clock was on by default gets it. Without it a small model has no time to give.
 *  Someone with every tool they can switch off already off keeps it that way. Document search always comes back. */
export const CLOCK_TOOL = 'get_current_datetime';
function addClockToolOnce(merged: any, saved: any): void {
  if (!Array.isArray(saved?.enabledTools) || saved.clockToolAdded || merged.settings.enabledTools.includes(CLOCK_TOOL)) return;
  if (saved.enabledTools.every((tool: string) => tool === 'search_knowledge_base')) return;
  merged.settings = { ...merged.settings, enabledTools: [...merged.settings.enabledTools, CLOCK_TOOL] };
}

// The removed MCP context auto-boost pinned context to 32768 (and maxTokens to 8192 /
// liteRTMaxTokens to 32768) on MCP enable and never restored it, causing OOM crashes
// and tanked tok/s on flagship devices. Reset anyone left at the boost ceiling back to
// the device-safe defaults. Idempotent: once reset, the values no longer match.
const MCP_BOOST_CTX_CEILING = 32768;
const MCP_BOOST_MAX_OUTPUT_TOKENS = 8192;
function migrateBoostedContext(
  merged: any,
  DEFAULT_SETTINGS: PersistedSettings,
): void {
  const s = merged.settings;
  if (!s) return;
  // Match the EXACT values the boost wrote, not `>=`. The boost set these to
  // precise constants; a `>=` test also clobbers a user who legitimately chose a
  // large context/maxTokens above the default, which this one-time migration must
  // not touch.
  if (s.contextLength === MCP_BOOST_CTX_CEILING) {
    s.contextLength = DEFAULT_SETTINGS.contextLength;
    // maxTokens was raised alongside contextLength by the boost; only reset it when the
    // boost's exact value is present, so a legitimately-large user maxTokens isn't clobbered.
    if (s.maxTokens === MCP_BOOST_MAX_OUTPUT_TOKENS)
      s.maxTokens = DEFAULT_SETTINGS.maxTokens;
  }
  if (s.liteRTMaxTokens === MCP_BOOST_CTX_CEILING) {
    s.liteRTMaxTokens = DEFAULT_SETTINGS.liteRTMaxTokens;
  }
}
/** 512 was the one batch default before batch became automatic (0). An install still on it
 *  never chose it, so it moves to auto and picks up 128 on HTP. Any other value was chosen. */
function migrateAutoBatch(merged: any): void {
  if (merged.settings?.nBatch === 512) merged.settings = { ...merged.settings, nBatch: 0 };
}
/** "Rewrite video prompts" was saved as enhanceVideoPrompts, off by default, so an off there was nobody's choice.
 *  An on was: it carries over. The new name also keeps out an old off that Sync still holds. */
function migrateVideoPromptChoice(merged: any): void {
  if (merged.settings?.enhanceVideoPrompts === undefined) return;
  const { enhanceVideoPrompts: chosen, ...settings } = merged.settings;
  merged.settings = chosen === true ? { describeVideoPrompts: true, ...settings } : settings;
}
export function migratePersistedState<TState>(
  persistedState: any,
  currentState: TState,
  context: PersistedStateMigrationContext,
): TState {
  const { defaultSettings, documentsPath } = context;
  const merged = {
    ...currentState,
    ...persistedState,
    settings: { ...defaultSettings, ...persistedState?.settings },
  };
  // Drop legacy download tracking fields. The unified downloadStore (backed
  // by the native Room DB) is now the source of truth. Persisted entries
  // from old versions are silently ignored on rehydrate.
  // Picks saved by a newer or broken build fall back to none, so the app looks as it always did.
  const picks = merged.onboardingPicks;
  if (picks != null && !(Array.isArray(picks.groups) && Array.isArray(picks.parts))) {
    merged.onboardingPicks = null;
  }
  // Only a stored `false` turns a feature off; anything else (missing, broken) reads as on.
  merged.featureSwitches = parseFeatureSwitches(merged.featureSwitches);
  merged.featureSwitchStamps = parseStampedFeatureSwitches(merged.featureSwitchStamps);
  // A switch turned off before switches were stamped keeps that flip, at the dawn of time, so any
  // later flip on a paired device still wins.
  for (const [id, on] of Object.entries(merged.featureSwitches) as Array<[SwitchableFeature, boolean]>) {
    if (!on && !merged.featureSwitchStamps[id]) {
      merged.featureSwitchStamps = { ...merged.featureSwitchStamps, [id]: { on: false, at: 0 } };
    }
  }
  // A chip still marked as being measured when the app starts is one the app closed on.
  const measuring = persistedState?.measuringBackend;
  if (measuring) {
    merged.closedAppBackends = { ...merged.closedAppBackends, [measuring.backend]: measuring.build };
    merged.measuringBackend = null;
  }
  // Once: a saved 50 stays, and PictureStepsCard recommends the model's own step count. A 50 picked after that hears nothing.
  const saved = persistedState?.settings;
  if (saved && !saved.imageStepsChecked && saved.imageSteps === OLD_DEFAULT_IMAGE_STEPS) {
    merged.pictureStepsNoteDue = true;
  }
  delete merged.downloadProgress;
  delete merged.activeBackgroundDownloads;
  delete merged.imageModelDownloading;
  delete merged.imageModelDownloadIds;
  delete merged.imageModelDownloadId;
  // modelLoadingStrategy was removed (the residency manager owns swapping now).
  if (merged.settings?.modelLoadingStrategy !== undefined) {
    delete merged.settings.modelLoadingStrategy;
  }
  if (persistedState?.settings && !persistedState.settings.cacheType) {
    merged.settings = {
      ...merged.settings,
      cacheType: persistedState.settings.flashAttn ? 'q8_0' : 'f16',
      flashAttn: true,
    };
  }
  if (persistedState?.settings && !persistedState.settings.inferenceBackend) {
    merged.settings = {
      ...merged.settings,
      inferenceBackend:
        Platform.OS === 'ios'
          ? INFERENCE_BACKENDS.METAL
          : INFERENCE_BACKENDS.CPU,
    };
  }

  if (
    merged.checklistDismissed &&
    merged.onboardingChecklist &&
    !Object.values(merged.onboardingChecklist).every(Boolean)
  )
    merged.checklistDismissed = false;
  migrateEnabledTools(merged);
  addClockToolOnce(merged, saved);
  migrateBoostedContext(merged, defaultSettings);
  migrateAutoBatch(merged);
  migrateVideoPromptChoice(merged);
  migrateGeneratedImageTimestamps(merged);
  migrateGeneratedImagePaths(merged, documentsPath);
  migrateGeneratedVideoPrompts(merged);
  return merged as TState;
}

/** Keep generated-image paths valid when iOS gives the app a new container UUID on install. */
function migrateGeneratedImagePaths(merged: any, documentsPath?: string): void {
  if (!documentsPath || !Array.isArray(merged.generatedImages)) return;
  merged.generatedImages = merged.generatedImages.map((image: any) => {
    if (typeof image?.imagePath !== 'string') return image;
    const match =
      /\/Containers\/Data\/Application\/[^/]+\/Documents\/(generated_images\/.+)$/.exec(
        image.imagePath,
      );
    return match
      ? { ...image, imagePath: `${documentsPath}/${match[1]}` }
      : image;
  });
}

/**
 * Generated images stamped with epoch milliseconds as text, put right.
 *
 * The Android image module wrote `"1786317315833"`, which satisfies `createdAt: string` and is a date
 * to nobody: the gallery showed it as invalid, and every sync peer refused the image because
 * `Date.parse` answers NaN. The producers now write ISO-8601, but a phone that has generated images
 * already holds the old value, and nothing else would ever rewrite it.
 */
function migrateGeneratedImageTimestamps(merged: any): void {
  if (!Array.isArray(merged.generatedImages)) return;
  merged.generatedImages = merged.generatedImages.map((image: any) => {
    const epochMs = Number(image?.createdAt);
    return typeof image?.createdAt === 'string' &&
      /^\d+$/.test(image.createdAt) &&
      Number.isFinite(epochMs)
      ? { ...image, createdAt: new Date(epochMs).toISOString() }
      : image;
  });
}

/**
 * Video prompts that carry a model's reasoning, put right. The prompt rewrite kept a thinking model's
 * whole reply, `<think>` and all; the prompt is the clip's title on its card, viewer and library, and
 * Extend sends it on to the video model. New clips keep the answer only; this repairs saved ones.
 */
function migrateGeneratedVideoPrompts(merged: any): void {
  if (!Array.isArray(merged.generatedVideos)) return;
  merged.generatedVideos = merged.generatedVideos.map((video: any) => {
    if (typeof video?.prompt !== 'string') return video;
    const prompt = withoutReasoning(video.prompt);
    return prompt === video.prompt ? video : { ...video, prompt };
  });
}
