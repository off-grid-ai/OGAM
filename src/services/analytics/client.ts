/**
 * The ONE module that imports the PostHog SDK. It builds a client with every privacy option the
 * spec requires (docs/ANALYTICS.md) and gives the analytics owner four verbs: capture, screen,
 * register, and shut down (keeping or forgetting the anonymous ID).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import PostHog, { PostHogPersistedProperty } from 'posthog-react-native';
import { POSTHOG_API_KEY, POSTHOG_HOST } from '../../config/analytics';
import { ignore, languageOnly } from './values';

type Properties = Record<string, unknown>;
type CaptureEvent = { event: string; properties?: Properties };

/**
 * Remote config is fetched on every start and cannot be switched off by an option. This app uses
 * no flags, surveys or remote settings, so the client skips the request: the only requests it
 * makes are event batches.
 */
class OffGridPostHog extends PostHog {
  reloadRemoteConfigAsync(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}

export interface AnalyticsClientOptions {
  crashes: boolean;
  /** Return the event to send, or null to drop it. */
  beforeSend: (event: CaptureEvent) => CaptureEvent | null;
}

export interface AnalyticsClient {
  /** `at`: when it happened, for an event sent later than it happened (a session closed on return). */
  capture(event: string, properties?: Properties, at?: number): void;
  screen(name: string, properties?: Properties): void;
  register(properties: Properties): void;
  /** Send what is queued now, and keep going. */
  flush(): void;
  /** Send what is queued and stop. The anonymous ID is kept. */
  close(): Promise<void>;
  /** Opt-out: drop what is queued, reset the anonymous ID and stop. */
  forget(): Promise<void>;
  /** Drop queued events that `keep` rejects, without stopping or resetting the anonymous ID. */
  dropQueued(keep: (event: string) => boolean): void;
}

/** Debug builds and a missing key never create the SDK. */
export function analyticsBuildAllowed(): boolean {
  return !__DEV__ && POSTHOG_API_KEY.length > 0;
}

function appProperties<T extends { $locale?: string | null; $timezone?: string | null }>(props: T): T {
  return { ...props, $timezone: null, $locale: languageOnly(props.$locale ?? undefined) };
}

export function createAnalyticsClient(options: AnalyticsClientOptions): AnalyticsClient {
  const posthog = new OffGridPostHog(POSTHOG_API_KEY, {
    host: POSTHOG_HOST,
    persistence: 'file',
    // The app's own AsyncStorage, named explicitly rather than discovered as an optional peer.
    customStorage: AsyncStorage,
    // The app sends its own `app_opened` / `app_backgrounded`. The SDK's lifecycle events are not
    // in the spec, and its "Application Opened" carries the deep link URL the app opened with.
    captureAppLifecycleEvents: false,
    enableSessionReplay: false,
    preloadFeatureFlags: false,
    disableRemoteFeatureFlags: true,
    disableSurveys: true,
    disableGeoip: true,
    personProfiles: 'never',
    setDefaultPersonProperties: false,
    capturePushNotificationSubscriptions: false,
    capturePushNotificationOpened: false,
    customAppProperties: appProperties,
    errorTracking: {
      autocapture: options.crashes
        ? { uncaughtExceptions: true, unhandledRejections: true, console: false, nativeCrashes: false }
        : false,
      exceptionSteps: { enabled: false },
    },
    before_send: event => options.beforeSend(event as CaptureEvent) as typeof event | null,
  });

  return {
    capture: (event, properties, at) =>
      posthog.capture(event, properties as never, at === undefined ? undefined : { timestamp: new Date(at) }),
    screen: (name, properties) => {
      posthog.screen(name, properties as never).catch(ignore);
    },
    register: properties => {
      posthog.register(properties as never).catch(ignore);
    },
    flush: () => {
      posthog.flush().catch(ignore);
    },
    close: () => posthog.shutdown(),
    dropQueued: keep => {
      // before_send runs before an event is queued, so a queued event was allowed when it was taken;
      // this removes the ones a later consent change no longer allows.
      const queue = posthog.getPersistedProperty<Array<{ message?: { event?: string } }>>(PostHogPersistedProperty.Queue) ?? [];
      posthog.setPersistedProperty(PostHogPersistedProperty.Queue, queue.filter(item => keep(item.message?.event ?? '')));
    },
    forget: async () => {
      await posthog.optOut();
      posthog.setPersistedProperty(PostHogPersistedProperty.Queue, null);
      posthog.reset();
      await posthog.shutdown();
    },
  };
}

/**
 * One event straight to PostHog's capture endpoint, outside the opt-in client, for a send the person
 * asked for themselves (a content report). No SDK, no anonymous ID, no queue, no person profile:
 * it neither needs nor turns on analytics. Rejects when PostHog did not take it.
 */
export async function sendOneEvent(event: string, properties: Properties): Promise<void> {
  const res = await fetch(`${POSTHOG_HOST}/i/v0/e/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: POSTHOG_API_KEY,
      event,
      // A fresh ID per send, so a report links to no install and no analytics history.
      distinct_id: `${event}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      properties: { ...properties, $process_person_profile: false, $geoip_disable: true },
    }),
  });
  if (!res.ok) throw new Error(`${event} not sent (${res.status})`);
}
