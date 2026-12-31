/**
 * Opt-in analytics: the single owner of consent, the SDK client, super properties, screens,
 * flows and the events in docs/ANALYTICS.md. Every other module reports facts through the
 * functions here; none of them imports the SDK.
 *
 * - Off by default. The client exists only while Anonymous stats or Crash reports is on, and only in a
 *   release build with a key. Before that, every call here is a no-op and nothing is queued.
 * - Anonymous stats gates every event except `$exception` and `unclean_exit`, which Crash reports gates.
 * - Turning both off opts out: what is queued is dropped and the anonymous ID is reset.
 */
import { AppState, Platform, type AppStateStatus } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import RNFS from 'react-native-fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAppStore } from '../../stores/appStore';
import { selectHasProAccess } from '../../stores/proAccessSlice';
import { appVersion } from '../../utils/appVersion';
import { hardwareService } from '../hardware';
import { analyticsBuildAllowed, createAnalyticsClient, sendOneEvent, type AnalyticsClient } from './client';
import { scrubExceptionProperties } from './scrub';
import { markForeground, markStageEnded, markStageStarted, takeUncleanExit } from './uncleanExit';
import { maybePromptAfterFailure, maybePromptAfterFirstChat } from './consentPrompt';
import type { BoostPromoSurface, HelperLevel } from '@offgrid/models';
import { SessionTally, type ScrollBucket, type SummaryCounter } from './sessionTally';
import { ReplyWait, type MissedReply } from './replyWait';
import { readOpenDownloads, saveOpenDownloads, type OpenDownload } from './openDownloads';
import { countScribe, setInteractionSink, setScreenSink, type ScribeAct, type ScribeOrigin } from './interactions';
import {
  batteryPct,
  bytesToGb,
  contextBucket,
  errorCode,
  ignore,
  modelRef,
  screenName,
  settingChangeKey,
  languageOnly,
  ms,
  msSince,
  oneDecimal,
  releaseChannel,
  sizeBucket,
} from './values';

type Properties = Record<string, unknown>;
export type ConsentSource = 'setup' | 'settings' | 'failure_prompt' | 'first_chat_prompt';
export type Flow =
  | 'onboarding'
  | 'model_transfer'
  | 'sync_pairing'
  | 'remote_server'
  | 'voice_setup'
  | 'image_setup'
  | 'video_setup'
  | 'video_story'
  | 'connector_add'
  | 'pro_upgrade';
export type Feature =
  | 'voice_input'
  | 'tts'
  | 'image_generation'
  | 'video_generation'
  | 'vision'
  | 'web_search'
  | 'tools'
  | 'mcp_tool'
  | 'remote_server'
  | 'browser_action'
  | 'clipboard'
  | 'meetings'
  | 'sync'
  | 'scribe'
  | 'improve'
  | 'notes'
  | 'vault';
export type Modality = 'text' | 'vision' | 'image' | 'video' | 'stt' | 'tts' | 'embedding';
export type Outcome = 'done' | 'stopped' | 'failed';

/** What a model is, in the spec's words: `model`, `quant`, `engine`, `backend`. */
export interface ModelFacts {
  model: string;
  quant?: string;
  engine: string;
  backend: string;
  /** Our other models still in memory when a load starts (residency keys), or `none`. */
  residents?: string;
}

const CRASH_EVENTS = new Set(['$exception', 'unclean_exit']);
const SNAPSHOT_DAY_KEY = 'offgrid.analytics.snapshotDay';
const PENDING_SESSION_KEY = 'offgrid.analytics.pendingSession';
const FIRST_MESSAGE_KEY = 'offgrid.analytics.firstMessageSent';
/**
 * A session ends after this long in the background: PostHog's own session rule. A shorter trip (switching
 * apps for a moment) carries on the same session, so it sends no `app_backgrounded` or `session_summary`.
 */
const SESSION_GAP_MS = 30 * 60 * 1000;
/** The open session's counters reach the disk this long after a change, so a crash loses at most this much. */
const PERSIST_DELAY_MS = 1_000;
const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
const moduleLoadedAt = Date.now();

let client: AnalyticsClient | null = null;
let clientCrashes = false;
let clientUsage = false;
let consentChain: Promise<void> = Promise.resolve();
let stopListening: (() => void) | null = null;
/** Set by startAnalytics, before any snapshot can run. */
let featureSnapshot: () => Record<string, boolean>;
let usageSnapshot: (() => Promise<Properties>) | undefined;
let foregroundAt = Date.now();
let ramGb: number | undefined;

// ── consent + client ───────────────────────────────────────────────────────────

function consent(): { usage: boolean; crashes: boolean } {
  const { analyticsUsage, analyticsCrashes } = useAppStore.getState().settings;
  return { usage: !!analyticsUsage, crashes: !!analyticsCrashes };
}

function beforeSend(event: { event: string; properties?: Properties }) {
  const { usage, crashes } = consent();
  const crash = CRASH_EVENTS.has(event.event);
  if (crash ? !crashes : !usage) return null;
  // An event can be captured before registration lands; every event still carries the spec's
  // properties.
  const properties = { ...superProperties(), ...(ramGb === undefined ? {} : { ram_gb: ramGb }), ...event.properties };
  if (event.event !== '$exception') return { ...event, properties };
  return { ...event, properties: scrubExceptionProperties(properties) };
}

function superProperties(): Properties {
  const version = appVersion();
  const locale = Intl.DateTimeFormat().resolvedOptions().locale;
  return {
    platform: Platform.OS,
    app_version: version,
    channel: releaseChannel(version),
    pro: selectHasProAccess(useAppStore.getState()),
    device_class: DeviceInfo.isTablet() ? 'tablet' : 'phone',
    os_version: DeviceInfo.getSystemVersion(),
    locale: languageOnly(locale),
  };
}

async function applyConsent(): Promise<void> {
  const { usage, crashes } = consent();
  if (!usage && !crashes) {
    const previous = client;
    client = null;
    clientUsage = false;
    replyWait.forget();
    downloads.clear();
    foundFailed.clear();
    saveOpenDownloads(downloads);
    if (previous) await previous.forget();
    return;
  }
  // Usage withdrawn with Crash reports kept: usage events already queued must not upload later.
  // Crash events, the client and the anonymous ID stay (forget() is for a full opt-out).
  if (client && clientUsage && !usage) client.dropQueued(event => CRASH_EVENTS.has(event));
  if (!usage) {
    replyWait.forget();
    downloads.clear();
    foundFailed.clear();
    saveOpenDownloads(downloads);
  }
  clientUsage = usage;
  if (!analyticsBuildAllowed() || (client && clientCrashes === crashes)) return;
  if (client) {
    const previous = client;
    client = null;
    await previous.close();
  }
  client = createAnalyticsClient({ crashes, beforeSend });
  clientCrashes = crashes;
  client.register(superProperties());
  DeviceInfo.getTotalMemory()
    .then(total => {
      ramGb = Math.round(total / GB);
      client?.register({ ram_gb: ramGb });
    })
    .catch(ignore);
}

/** Bring the client in line with the stored consent. Calls run one at a time, in order. */
function syncClient(): Promise<void> {
  consentChain = consentChain
    .then(applyConsent)
    .then(refreshSession)
    .catch(ignore);
  return consentChain;
}

function capture(event: string, properties: Properties = {}, at?: number): void {
  if (!client) return;
  const clean: Properties = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== undefined) clean[key] = value;
  }
  client.capture(event, clean, at);
}

/**
 * Store consent and (re)build the client to match. Turning analytics on from fully off sends
 * `analytics_opted_in` with the source of the choice.
 */
export function setAnalyticsConsent(
  next: { usage?: boolean; crashes?: boolean },
  source: ConsentSource,
): Promise<void> {
  const before = consent();
  const after = {
    usage: next.usage ?? before.usage,
    crashes: next.crashes ?? before.crashes,
  };
  useAppStore.getState().updateSettings({
    analyticsUsage: after.usage,
    analyticsCrashes: after.crashes,
    analyticsAsked: true,
  });
  // Never rejects: a consent change must not surface as an error in the UI that made it.
  return syncClient()
    .then(() => {
      if (before.usage || !after.usage) return;
      capture('analytics_opted_in', { source });
      // Auto Setup was shown before the person could opt in, so its start was not sent then.
      if (source !== 'setup') return;
      replayFlowStart('onboarding');
      sendPendingPicks();
    })
    .catch(ignore);
}

/** Called once the app has finished starting and its settings are hydrated. */
export function startAnalytics(
  features: () => Record<string, boolean>,
  usage?: () => Promise<Properties>,
): () => void {
  featureSnapshot = features;
  usageSnapshot = usage;
  stopListening?.();
  stopListening = useAppStore.subscribe((state, prev) => {
    const now = state.settings;
    const was = prev.settings;
    if (now.analyticsUsage !== was.analyticsUsage || now.analyticsCrashes !== was.analyticsCrashes) {
      syncClient().catch(ignore);
    }
    const pro = selectHasProAccess(state);
    if (pro !== selectHasProAccess(prev)) client?.register({ pro });
    if (now !== was) countSettingChanges(now as unknown as Properties, was as unknown as Properties);
    if (state.themeMode !== prev.themeMode) countSetting(settingChangeKey('theme', state.themeMode));
    if (state.activeImageModelId && state.activeImageModelId !== prev.activeImageModelId) {
      modelSelected('image', state.activeImageModelId);
    }
    if (state.activeVideoModelId && state.activeVideoModelId !== prev.activeVideoModelId) {
      modelSelected('video', state.activeVideoModelId);
    }
    if (state.downloadedModels !== prev.downloadedModels || state.downloadedImageModels !== prev.downloadedImageModels) {
      reportArrivedDownloads(state.downloadedModels, state.downloadedImageModels);
    }
  });
  setScreenSink({ subScreen: trackSubScreen, sheetShown, sheetHidden });
  foregroundAt = Date.now();
  stopAppState?.();
  const appStateSubscription = AppState.addEventListener('change', onAppStateChange);
  stopAppState = () => appStateSubscription.remove();
  session = SessionTally.start(Date.now());
  syncClient()
    .then(async () => {
      await reportPreviousSession();
      await resumeDownloads();
      capture('app_opened', { cold_start_ms: ms(Date.now() - moduleLoadedAt) });
      const unclean = await takeUncleanExit(appVersion());
      if (unclean) {
        capture('unclean_exit', {
          stage: unclean.stage,
          model: unclean.model,
          engine: unclean.engine,
          backend: unclean.backend,
          free_ram_gb: unclean.free_ram_gb,
          residents: unclean.residents,
          elapsed_ms: ms(Date.now() - unclean.startedAt),
        });
      }
      await snapshotFeaturesDaily();
    })
    .catch(ignore);
  // The App unmounting: send what is queued and stop the client's timers. The ID is kept.
  return () => {
    stopListening?.();
    stopListening = null;
    stopAppState?.();
    stopAppState = null;
    setInteractionSink(null);
    setScreenSink(null);
    cancelPersist();
    const previous = client;
    client = null;
    previous?.close().catch(ignore);
  };
}

// ── app lifecycle + screens ────────────────────────────────────────────────────

let currentScreen: string | null = null;
let screenShownAt: number | null = null;
let screenElapsed = 0;

let stopAppState: (() => void) | null = null;
let inBackground = false;
/** When the app last went to the background, while that trip lasts; 0 in the foreground. */
let backgroundedAt = 0;

/**
 * Only a real trip to the background counts. iOS also passes through `inactive` at a cold launch and
 * under every system dialog; counting that sent a second `app_opened` 128 ms after launch.
 */
function onAppStateChange(next: AppStateStatus): void {
  if (next === 'background' && !inBackground) {
    inBackground = true;
    appBackgrounded();
  } else if (next === 'active' && inBackground) {
    inBackground = false;
    appForegrounded();
  }
}

function appForegrounded(): void {
  foregroundAt = Date.now();
  // The app-state listener starts with the session, and a return always follows a trip away.
  const current = session as SessionTally;
  const away = backgroundedAt;
  backgroundedAt = 0;
  if (foregroundAt - away < SESSION_GAP_MS) {
    // A short trip: the same session carries on, its foreground time adding up across the trips.
    current.foreground(foregroundAt);
    persistSoon();
  } else {
    endSession(current, away);
    session = SessionTally.start(foregroundAt);
    if (currentScreen) session.screenViewed(currentScreen, foregroundAt);
  }
  markForeground(true);
  if (currentScreen) screenShownAt = Date.now();
  capture('app_opened');
  snapshotFeaturesDaily().catch(ignore);
}

function appBackgrounded(): void {
  markForeground(false);
  if (screenShownAt !== null) screenElapsed += Date.now() - screenShownAt;
  screenShownAt = null;
  // Nothing is sent yet: the session ends only if the app stays away SESSION_GAP_MS. It is kept on
  // disk, so a kill in the background still sends it on the next launch.
  const now = Date.now();
  backgroundedAt = now;
  session?.background(now);
  cancelPersist();
  persist();
  // Sent now, not kept for the next launch: someone who gives up on a first reply may never come back.
  const missed = usageOn() ? replyWait.left(now, chatModelDownloading()) : null;
  if (missed) {
    captureMissedReply(missed);
    client?.flush();
  }
}

/** Show a view: the route, a tab inside it (`models:text`) or a sheet over it (`chat:model-selector`). */
function showView(name: string): void {
  if (name === currentScreen) return;
  const now = Date.now();
  const shownMs = screenShownAt === null ? 0 : now - screenShownAt;
  const prevMs = currentScreen ? screenElapsed + shownMs : undefined;
  client?.screen(name, { screen: name, prev_screen: currentScreen ?? undefined, prev_ms: ms(prevMs) });
  if (usageOn()) {
    session?.screenViewed(name, now);
    persistSoon();
  }
  currentScreen = name;
  screenShownAt = now;
  screenElapsed = 0;
}

/** The route the person is on (never params), in the spec's form: `ProjectDetail` → `project-detail`. */
let routeScreen: string | null = null;
/** The route, or the tab shown inside it. */
let routeView: string | null = null;
const openSheets: string[] = [];

/** A route name only (never params). */
export function trackScreen(name: string | undefined): void {
  const screen = screenName(name);
  if (!screen || screen === routeScreen) return;
  routeScreen = screen;
  routeView = screen;
  openSheets.length = 0;
  showView(screen);
}

/** A tab inside the current route, e.g. the Models screen's tabs: `models:<tab>`. */
function trackSubScreen(sub: string): void {
  const part = screenName(sub);
  if (!routeScreen || !part) return;
  routeView = `${routeScreen}:${part}`;
  if (openSheets.length === 0) showView(routeView);
}

/** A sheet or modal over the current route: `<screen>:<sheet>`. */
function sheetShown(sheet: string): void {
  const part = screenName(sheet);
  if (!routeScreen || !part) return;
  openSheets.push(part);
  showView(`${routeScreen}:${part}`);
}

function sheetHidden(sheet: string): void {
  const part = screenName(sheet);
  const index = part ? openSheets.lastIndexOf(part) : -1;
  if (index < 0) return;
  openSheets.splice(index, 1);
  // A sheet opens only over a route, so the route and its view are known here.
  const top = openSheets[openSheets.length - 1];
  showView(top ? `${routeScreen}:${top}` : (routeView as string));
}

// ── session summary ────────────────────────────────────────────────────────────

let session: SessionTally | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function usageOn(): boolean {
  return client !== null && consent().usage;
}

/** Taps, long-presses and errors are counted per screen: `<screen>:<id>`. */
const SCREEN_SCOPED = new Set<SummaryCounter>(['actions', 'long_press', 'errors_shown']);

const sink = {
  count(counter: SummaryCounter, key: string): void {
    // The session stays open through a short trip away, but nothing done in the background counts.
    if (!session || inBackground) return;
    const scoped = SCREEN_SCOPED.has(counter) ? `${routeScreen ?? 'app'}:${key}` : key;
    session.count(counter, scoped, Date.now());
    persistSoon();
  },
  scrolled(pct: ScrollBucket): void {
    if (session && !inBackground && currentScreen && session.scrolled(currentScreen, pct, Date.now())) persistSoon();
  },
};

/** Counters run only while Anonymous stats is on; turning it off forgets the open session's. */
function refreshSession(): void {
  if (usageOn()) {
    setInteractionSink(sink);
    return;
  }
  setInteractionSink(null);
  if (session) session = SessionTally.start(Date.now());
  AsyncStorage.removeItem(PENDING_SESSION_KEY).catch(ignore);
}

function persist(): void {
  persistTimer = null;
  if (!session || !usageOn()) return;
  const pending = { ...session.toJSON(), backgroundedAt };
  AsyncStorage.setItem(PENDING_SESSION_KEY, JSON.stringify(pending)).catch(ignore);
}

/** One disk write per burst of interactions, not one per tap. */
function persistSoon(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(persist, PERSIST_DELAY_MS);
}

function cancelPersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
}

/**
 * A trip to the background longer than SESSION_GAP_MS closes the session, as of when it went to the
 * background: one `app_backgrounded` and one `session_summary`, then its counters go.
 */
function endSession(ended: SessionTally, at: number): void {
  session = null;
  usedThisSession.clear();
  promoShownThisSession.clear();
  stepUpShownThisSession.clear();
  // Both are usage events: with Anonymous stats off, beforeSend drops them.
  capture('app_backgrounded', { session_ms: ended.sessionMs(at) }, at);
  capture('session_summary', ended.summary(at), at);
  AsyncStorage.removeItem(PENDING_SESSION_KEY).catch(ignore);
}

/** On launch: a session the previous launch never closed (it was killed or crashed) is sent now. */
async function reportPreviousSession(): Promise<void> {
  const raw = await AsyncStorage.getItem(PENDING_SESSION_KEY).catch(ignore);
  if (!raw) return;
  await AsyncStorage.removeItem(PENDING_SESSION_KEY).catch(ignore);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const previous = SessionTally.restore(parsed);
  if (!previous) return;
  // Only reached with Anonymous stats on: refreshSession, which runs first, drops it otherwise.
  const away = (parsed as { backgroundedAt?: unknown }).backgroundedAt;
  if (typeof away === 'number' && away > 0) {
    // Closed in the background and never reopened in time: the session ended when it went away.
    capture('app_backgrounded', { session_ms: previous.sessionMs(away) }, away);
    capture('session_summary', previous.summary(away), away);
  } else {
    // Killed or crashed in the foreground.
    capture('session_summary', { ...previous.summary(previous.state.lastAt), recovered: true }, previous.state.lastAt);
  }
}

function countSetting(key: string | null): void {
  if (key && usageOn()) sink.count('settings_changed', key);
}

function countSettingChanges(now: Properties, was: Properties): void {
  for (const key of Object.keys(now)) {
    if (now[key] !== was[key]) countSetting(settingChangeKey(key, now[key]));
  }
}

async function snapshotFeaturesDaily(): Promise<void> {
  if (!client || !consent().usage) return;
  const today = new Date().toISOString().slice(0, 10);
  const last = await AsyncStorage.getItem(SNAPSHOT_DAY_KEY).catch(ignore);
  if (last === today) return;
  await AsyncStorage.setItem(SNAPSHOT_DAY_KEY, today).catch(ignore);
  capture('features_snapshot', featureSnapshot());
  // A snapshot that cannot be read is skipped, not sent empty.
  const usage = usageSnapshot ? await usageSnapshot().catch(ignore) : undefined;
  if (usage) capture('usage_snapshot', usage);
}

// ── flows ──────────────────────────────────────────────────────────────────────

const flows = new Map<Flow, { startedAt: number; lastStep?: string; steps: Properties[] }>();

export function flowStarted(flow: Flow, firstStep?: string, properties?: Properties): void {
  flows.set(flow, { startedAt: Date.now(), steps: [] });
  capture('flow_started', { flow });
  if (firstStep) flowStep(flow, firstStep, properties);
}

/** A step of a flow that may already be running (onboarding's picks come before model setup). */
export function flowResumed(flow: Flow, step: string): void {
  if (flows.has(flow)) flowStep(flow, step);
  else flowStarted(flow, step);
}

/** Send a flow's start and its steps so far again, keeping its clock: it began before the person opted in. */
function replayFlowStart(flow: Flow): void {
  const state = flows.get(flow);
  if (!state) return;
  capture('flow_started', { flow });
  for (const step of state.steps) capture('flow_step', { flow, ...step });
}

let pendingPicks: Properties | undefined;

/**
 * What the person picked in onboarding (group and feature ids), or that they skipped. It happens before
 * they can opt in on model setup, so it is kept and sent then.
 */
export function onboardingPicked(picks: { groups: readonly string[]; parts: readonly string[] } | null): void {
  pendingPicks = {
    groups: picks ? picks.groups.join(',') : undefined,
    features: picks ? picks.parts.join(',') : undefined,
    skipped: picks === null,
  };
  if (client && consent().usage) sendPendingPicks();
}

function sendPendingPicks(): void {
  if (!pendingPicks) return;
  capture('onboarding_picks', pendingPicks);
  pendingPicks = undefined;
}

/** A step counts only inside a flow that started. */
export function flowStep(flow: Flow, step: string, properties?: Properties): void {
  const state = flows.get(flow);
  if (!state || state.lastStep === step) return;
  state.lastStep = step;
  state.steps.push({ step, ...properties });
  capture('flow_step', { flow, step, ...properties });
}

export function flowFinished(flow: Flow, outcome: 'done' | 'failed' | 'cancelled', error?: unknown): void {
  const state = flows.get(flow);
  if (!state) return;
  flows.delete(flow);
  capture('flow_finished', {
    flow,
    outcome,
    duration_ms: ms(Date.now() - state.startedAt),
    failed_step: outcome === 'failed' ? state.lastStep : undefined,
    error_code: outcome === 'failed' && error !== undefined ? errorCode(error) : undefined,
  });
}

/** A Pro feature was gated: the person was sent to the Pro page instead of the feature. */
export function proGateShown(feature: string): void {
  flowStarted('pro_upgrade', 'gate_shown', { feature });
}

export function proPaywallViewed(): void {
  if (!flows.has('pro_upgrade')) flowStarted('pro_upgrade');
  flowStep('pro_upgrade', 'paywall_viewed');
}

/** Pro was activated on this device (the purchase itself happens on the web). */
export function proPurchased(): void {
  flowStep('pro_upgrade', 'purchased');
  flowFinished('pro_upgrade', 'done');
}

// ── actions ────────────────────────────────────────────────────────────────────

export function track(
  event: 'chat_created' | 'reply_regenerated' | 'project_created' | 'problem_reported',
): void {
  capture(event);
}

/** What led to the rating ask: the 2nd successful reply (`text`) or image (`image`). */
export type RatingTrigger = 'text' | 'image';

/** The in-chat rating ask. `platform` rides on every event, so these carry only the trigger. */
export function ratingPromptShown(trigger: RatingTrigger): void {
  capture('rating_prompt_shown', { trigger });
}

/** `route`: `native` (the store's own dialog) or `store_link` (the fallback store page). */
export function ratingPromptRateTapped(trigger: RatingTrigger, route: 'native' | 'store_link'): void {
  capture('rating_prompt_rate_tapped', { trigger, route });
}

/** `choice`: `not_now` (Not now, swipe or tap outside) or `never` (Don't ask again). */
export function ratingPromptDismissed(trigger: RatingTrigger, choice: 'not_now' | 'never'): void {
  capture('rating_prompt_dismissed', { trigger, choice });
}

/** The "Star on GitHub" row was tapped. */
export function githubStarTapped(source: 'settings'): void {
  capture('github_star_tapped', { source });
}

/** Used many times in a sitting, so each is sent at most once per session (the event budget). */
const ONCE_PER_SESSION: ReadonlySet<Feature> = new Set<Feature>(['scribe', 'improve', 'notes', 'vault']);
const usedThisSession = new Set<Feature>();

/** Usage events can go out now. A once-per-session event spends its one send only then. */
const usageLive = (): boolean => client !== null && clientUsage;

export function featureUsed(feature: Feature): void {
  if (ONCE_PER_SESSION.has(feature)) {
    if (!usageLive() || usedThisSession.has(feature)) return;
    usedThisSession.add(feature);
  }
  capture('feature_used', { feature });
}

/** The private cloud (Boost) promo: shown, its button tapped, or closed, and where. */
export function boostPromo(action: 'shown' | 'clicked' | 'dismissed', surface: BoostPromoSurface): void {
  // Shown on every visit to the screen, so sent once per session per surface (the event budget).
  if (action === 'shown') {
    if (!usageLive() || promoShownThisSession.has(surface)) return;
    promoShownThisSession.add(surface);
  }
  capture(`boost_promo_${action}`, { surface });
}
const promoShownThisSession = new Set<BoostPromoSurface>();

/** Why a smarter model was offered: a photo for a small model, the person asked, their first answer, one on its way, one that arrived, or a small model's own page. */
export type StepUpMoment = 'photo' | 'asked' | 'first_answer' | 'coming' | 'ready' | 'model_page';
export type StepUpAction = 'shown' | 'get' | 'retry' | 'switch' | 'open' | 'computer' | 'boost' | 'close';

/** The offer of a smarter model: shown (once per session per moment), or what the person chose. `fromLevel` is the
 * level of the model they are on, never its name. */
export function stepUp(moment: StepUpMoment, action: StepUpAction, fromLevel: HelperLevel): void {
  if (action === 'shown') {
    if (!usageLive() || stepUpShownThisSession.has(moment)) return;
    stepUpShownThisSession.add(moment);
  }
  capture('step_up', { moment, action, from_level: fromLevel });
}
const stepUpShownThisSession = new Set<StepUpMoment>();

/** A Scribe fix applied or dismissed, a word learned, or an Improve run: counted, and the feature
 * reported once per session. Never the text or the word. */
export function scribeUsed(origin: ScribeOrigin, act: ScribeAct): void {
  countScribe(origin, act);
  featureUsed(act === 'improve' ? 'improve' : 'scribe');
}

export function messageSent(facts: { hasImage: boolean; hasDocument: boolean; toolsEnabled: boolean }): void {
  capture('message_sent', {
    has_image: facts.hasImage,
    has_document: facts.hasDocument,
    tools_enabled: facts.toolsEnabled,
  });
  if (usageOn()) replyWait.sent(Date.now());
  noteFirstMessage();
  // Setup ends at the first reply (`first_reply`), not here: a message can wait on a model that never comes.
  flowStep('onboarding', 'first_message');
}

const replyWait = new ReplyWait();

function captureMissedReply(missed: MissedReply): void {
  capture('reply_missed', { ...missed, waited_ms: ms(missed.waited_ms) });
}

/** The app would not take the message: there is no chat model, or the one in use can't read the picture. */
export function messageBlocked(errorCodeFixed: 'no_model' | 'no_vision'): void {
  capture('reply_missed', { stage: 'waiting', end: 'blocked', waited_ms: 0, error_code: errorCodeFixed });
}

/** The first words of a reply are on the screen. */
export function replyWordsShown(): void {
  replyWait.wordsShown();
}

let firstMessageNoted = false;

/** `first_message`: once per launch, the time from launch, and from install for the first ever. */
function noteFirstMessage(): void {
  if (firstMessageNoted || !usageOn()) return;
  firstMessageNoted = true;
  const now = Date.now();
  (async () => {
    const before = await AsyncStorage.getItem(FIRST_MESSAGE_KEY).catch(ignore);
    const firstEver = !before;
    if (firstEver) {
      replyWait.firstEver();
      await AsyncStorage.setItem(FIRST_MESSAGE_KEY, '1').catch(ignore);
    }
    const installedAt = firstEver
      ? await Promise.resolve()
          .then(() => DeviceInfo.getFirstInstallTime())
          .catch(ignore)
      : undefined;
    capture('first_message', {
      since_launch_ms: ms(now - moduleLoadedAt),
      first_ever: firstEver,
      since_install_ms: msSince(installedAt, now),
    });
  })().catch(ignore);
}

export type MessageAction = 'copy' | 'edit' | 'delete';
export type DeletedItem = 'chat' | 'project' | 'document';
export type VideoAction = 'extend' | 'make_story' | 'save';
type ModelPickSource =
  | 'model_picker'
  | 'models_screen'
  | 'setup'
  | 'chat'
  | 'home'
  | 'settings'
  | 'video'
  | 'unknown';

export function messageAction(action: MessageAction): void {
  capture('message_action', { action });
}

export function itemDeleted(item: DeletedItem): void {
  capture('item_deleted', { item });
}

/** A video clip's follow-on: Extend, Make it a story, Save. */
export function videoAction(action: VideoAction): void {
  capture('video_action', { action });
}

/** Where the person was when they picked a model, from the screen and any sheet over it. */
function pickSource(): ModelPickSource {
  if (openSheets.includes('model-selector')) return 'model_picker';
  const screen = routeScreen ?? '';
  if (screen === 'models') return 'models_screen';
  if (screen === 'onboarding' || screen === 'auto-setup' || screen === 'advanced-setup') return 'setup';
  if (screen === 'chat' || screen === 'home') return screen;
  if (screen.startsWith('settings') || screen === 'model-settings') return 'settings';
  if (screen.startsWith('video') || screen.startsWith('studio')) return 'video';
  return 'unknown';
}

/** A model was picked (switched to). Image and video picks are seen on the store; text through here. */
export function modelSelected(modality: 'text' | 'image' | 'video', modelId: string): void {
  capture('model_selected', { modality, model: modelRef(modelId), source: pickSource() });
}

export function documentAdded(extension: string | undefined, sizeBytes: number | undefined): void {
  capture('document_added', { file_type: extension, size_bucket: sizeBucket(sizeBytes) });
}

// ── models ─────────────────────────────────────────────────────────────────────

function freeRamGb(): number | undefined {
  return oneDecimal(hardwareService.getAvailableMemoryGB());
}

async function socLabel(): Promise<string> {
  const soc = await hardwareService.getSoCInfo();
  return soc.appleChip ?? (soc.qnnVariant ? `${soc.vendor}-${soc.qnnVariant}` : soc.vendor);
}

/** Run a model load and report `model_loaded` / `model_load_failed`. The result is unchanged. */
export async function trackModelLoad<T>(
  facts: ModelFacts,
  run: () => Promise<T>,
  /** Facts known only once the model has loaded (a chat model's `low_memory`). */
  loadedFacts: () => Properties = () => ({}),
): Promise<T> {
  const startedAt = Date.now();
  const free = freeRamGb();
  markStageStarted({ stage: 'load', ...facts, free_ram_gb: free, startedAt, appVersion: appVersion() });
  replyWait.loadStarted();
  const report = (event: string, extra: Properties) => {
    socLabel()
      .then(soc => capture(event, { ...facts, soc, free_ram_gb: free, load_ms: ms(Date.now() - startedAt), ...extra }))
      .catch(ignore);
  };
  try {
    const result = await run();
    markStageEnded('load');
    replyWait.loadEnded();
    report('model_loaded', loadedFacts());
    flowStep('onboarding', 'model_loaded');
    return result;
  } catch (error) {
    markStageEnded('load');
    replyWait.loadEnded(errorCode(error));
    report('model_load_failed', { error_code: errorCode(error) });
    maybePromptAfterFailure();
    throw error;
  }
}

// ── generation ─────────────────────────────────────────────────────────────────

export interface GenerationMetrics {
  ttftMs?: number;
  tokensPerSec?: number;
  contextTokens?: number;
  /** The whole generation, sent for video (it has no first token). */
  durationMs?: number;
  /** The backend that ran, when it is known only at the end (video). */
  backend?: string;
  /** Video only: the clip started from a photo. */
  hasInitImage?: boolean;
  /** Video only: a draft or a final render. */
  quality?: 'draft' | 'final';
  /** Video only: the clip is a shot of a film. */
  story?: boolean;
  error?: unknown;
}

export type GenerationEnd = (outcome: Outcome, metrics?: GenerationMetrics) => void;

const MARKED_MODALITIES = new Set<Modality>(['text', 'vision', 'image', 'video']);

/** Start timing one generation. Call the returned function exactly once when it ends. */
export function generationStarted(modality: Modality, facts: ModelFacts): GenerationEnd {
  const startedAt = Date.now();
  const marked = MARKED_MODALITIES.has(modality);
  if (marked) {
    replyWait.generationStarted();
    markStageStarted({ stage: 'generate', ...facts, free_ram_gb: freeRamGb(), startedAt, appVersion: appVersion() });
  }
  let ended = false;
  return (outcome, metrics = {}) => {
    if (ended) return;
    ended = true;
    if (marked) {
      markStageEnded('generate');
      replyWait.answered();
      if (outcome === 'done' && flows.get('onboarding')?.steps.some(({ step }) => step === 'first_message')) {
        flowStep('onboarding', 'first_reply');
        flowFinished('onboarding', 'done');
      }
    }
    DeviceInfo.getPowerState()
      .catch(() => ({}) as { batteryLevel?: number; batteryState?: string })
      .then(power => {
        capture('generation_finished', {
          modality,
          model: facts.model,
          engine: facts.engine,
          backend: metrics.backend ?? facts.backend,
          outcome,
          duration_ms: ms(metrics.durationMs),
          ttft_ms: ms(metrics.ttftMs),
          tokens_per_sec: oneDecimal(metrics.tokensPerSec),
          context_tokens_bucket: contextBucket(metrics.contextTokens),
          battery_pct: batteryPct(power?.batteryLevel),
          charging: power?.batteryState ? power.batteryState === 'charging' || power.batteryState === 'full' : undefined,
          error_code: outcome === 'failed' ? errorCode(metrics.error) : undefined,
          has_init_image: modality === 'video' ? metrics.hasInitImage === true : undefined,
          quality: modality === 'video' ? metrics.quality ?? 'final' : undefined,
          story: modality === 'video' ? metrics.story === true : undefined,
        });
      })
      .catch(ignore);
    if (outcome === 'failed') maybePromptAfterFailure();
    if (outcome === 'done' && (modality === 'text' || modality === 'vision')) maybePromptAfterFirstChat();
  };
}

// ── downloads ──────────────────────────────────────────────────────────────────

export interface DownloadFacts {
  model: string;
  quant?: string;
  sizeBytes?: number;
  modelType: 'text' | 'image' | 'video' | 'stt' | 'tts';
}

const downloads = new Map<string, OpenDownload<DownloadFacts>>();
/** Attempts begun before this launch: their time includes the app being closed, so no speed is worked out. */
const resumedDownloads = new Set<string>();
/** Each start being sent, so an end that comes at once still follows it with the same facts. */
const startSent = new WeakMap<OpenDownload<DownloadFacts>, Promise<void>>();

function captureEnd(event: string, entry: OpenDownload<DownloadFacts>, facts: Properties): void {
  (startSent.get(entry) ?? Promise.resolve()).then(() => capture(event, { ...entry.props, ...facts })).catch(ignore);
}

function chatModelDownloading(): boolean {
  return [...downloads.values()].some(entry => entry.facts.modelType === 'text');
}

/** On launch: pick up the downloads the last launch left open, and end the ones whose model has arrived. */
async function resumeDownloads(): Promise<void> {
  if (!usageOn()) return;
  for (const [key, entry] of await readOpenDownloads<DownloadFacts>(Date.now())) {
    if (downloads.has(key)) continue;
    downloads.set(key, entry);
    resumedDownloads.add(key);
  }
  const { downloadedModels, downloadedImageModels } = useAppStore.getState();
  reportArrivedDownloads(downloadedModels, downloadedImageModels);
  for (const [key, code] of foundFailed) endFoundFailed(key, code);
  foundFailed.clear();
}

/** Downloads the phone says failed while the app was closed, read before the open ones were. */
const foundFailed = new Map<string, string | undefined>();

function endFoundFailed(key: string, code: string | undefined): void {
  if (!downloads.has(key)) return;
  if (code === 'user_cancelled') downloadDropped(key);
  else downloadEnded(key, 'failed', { code });
}

/** A download whose row came back failed: it ended while nobody was watching. */
export function downloadFoundFailed(key: string, code: string | undefined): void {
  if (downloads.has(key)) endFoundFailed(key, code);
  else if (usageOn()) foundFailed.set(key, code);
}

function closeDownload(key: string): OpenDownload<DownloadFacts> | undefined {
  const entry = downloads.get(key);
  if (!entry) return undefined;
  downloads.delete(key);
  saveOpenDownloads(downloads);
  return entry;
}

function setupFlow(modelType: DownloadFacts['modelType']): Flow | null {
  if (modelType === 'image') return 'image_setup';
  if (modelType === 'video') return 'video_setup';
  if (modelType === 'stt' || modelType === 'tts') return 'voice_setup';
  return null;
}

export function downloadStarted(key: string, facts: DownloadFacts): void {
  // Not opted in: no disk read, nothing kept.
  if (!client || !usageOn()) return;
  // One start per attempt. A queued row that gets its native id reports again while its attempt is
  // still open, which counted every download twice; a real retry comes after the attempt ended.
  if (downloads.has(key)) return;
  const props: Properties = {
    model: facts.model,
    quant: facts.quant,
    size_bucket: sizeBucket(facts.sizeBytes),
    // No connection-type reader is installed; see docs/ANALYTICS.md `network`.
    network: 'unknown',
  };
  const entry = { facts, startedAt: Date.now(), props };
  downloads.set(key, entry);
  resumedDownloads.delete(key);
  saveOpenDownloads(downloads);
  const sent = Promise.resolve()
    .then(() => RNFS.getFSInfo())
    .then(info => bytesToGb(info.freeSpace))
    .catch(ignore)
    .then(free => {
      props.free_storage_gb = free;
      if (downloads.get(key) === entry) saveOpenDownloads(downloads);
      capture('model_download_started', props);
    })
    .catch(ignore);
  startSent.set(entry, sent);
  const flow = setupFlow(facts.modelType);
  if (flow) flowStep(flow, 'model_picked');
}

/**
 * A download is done when its model is on the phone. Chat and image downloads finish by registering
 * the model and dropping their row, never through the store's completed status, so for months no
 * chat or image download ever reported finishing (PostHog, 2026-11-09: 0 of 2,300 GGUF starts). The
 * arrival of the model is the one fact every finish path shares, so it is what ends the download.
 */
function reportArrivedDownloads(
  textModels: ReadonlyArray<{ id: string }>,
  imageModels: ReadonlyArray<{ id: string }>,
): void {
  if (downloads.size === 0) return;
  const arrived = new Set([...textModels.map(m => m.id), ...imageModels.map(m => `image:${m.id}`)]);
  // Ending a download deletes it from the map; deleting the current key while iterating is safe.
  for (const key of downloads.keys()) {
    if (arrived.has(key)) downloadEnded(key, 'done');
  }
}

/** The person cancelled or removed a download. Its own event, never a failure. */
export function downloadDropped(key: string): void {
  const entry = closeDownload(key);
  if (!entry) return;
  const resumed = resumedDownloads.delete(key);
  captureEnd('model_download_cancelled', entry, { duration_ms: ms(Date.now() - entry.startedAt), resumed });
}

export function downloadEnded(key: string, outcome: 'done' | 'failed', error?: unknown): void {
  // Before the early return: a person who has not opted in has no download entry, and they are
  // the ones the failure prompt is for. A full phone is not ours to fix: the screen says what to do.
  if (outcome === 'failed' && errorCode(error) !== 'disk_full') maybePromptAfterFailure();
  const entry = closeDownload(key);
  if (!entry) return;
  const resumed = resumedDownloads.delete(key);
  const durationMs = Date.now() - entry.startedAt;
  if (entry.facts.modelType === 'text') replyWait.failed(outcome === 'failed' ? errorCode(error) : undefined);
  if (outcome === 'done') {
    // A same-millisecond finish (a resumed file already on disk) counts as one millisecond.
    const mbPerSec =
      entry.facts.sizeBytes && !resumed ? entry.facts.sizeBytes / MB / (Math.max(durationMs, 1) / 1000) : undefined;
    captureEnd('model_download_finished', entry, {
      duration_ms: ms(durationMs),
      mb_per_sec: oneDecimal(mbPerSec),
      resumed,
    });
  } else {
    captureEnd('model_download_failed', entry, { duration_ms: ms(durationMs), error_code: errorCode(error), resumed });
  }
  const flow = setupFlow(entry.facts.modelType);
  if (flow && outcome === 'done') {
    flowStep(flow, 'downloaded');
    flowFinished(flow, 'done');
  }
}

/**
 * The person pressed Report on a generated image or video. Sent whether or not analytics is on,
 * because they asked for it; it does not start analytics. Only the prompt, the reason, the model
 * and the type go: never the picture or clip. Rejects when it could not be sent.
 */
export function contentReported(report: {
  type: 'image' | 'video';
  reason: string;
  prompt: string;
  model: string;
}): Promise<void> {
  return sendOneEvent('content_reported', {
    ...report,
    platform: Platform.OS,
    app_version: appVersion(),
  });
}
