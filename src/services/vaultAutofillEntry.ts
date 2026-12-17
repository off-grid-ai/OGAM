/**
 * Vault AutoFill on Android: Android's autofill asked Off Grid AI for a login, a card or a one-time
 * code (or offered to save what was typed), and the native service is waiting for the app to unlock the vault. The request opens the
 * Pro `VaultAutofill` route; that screen answers with `finishVaultAutofill`, which hands the values to
 * the other app (or nothing, which leaves its fields as they were) and goes back to it.
 *
 * iOS needs none of this: its AutoFill extension opens the vault itself.
 */
import { AppState, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import logger from '../utils/logger';
import { appSettled, type OutsideRequestNavigator } from '../utils/appSettled';

type VaultAutofillMode = 'fill' | 'pick' | 'save';

/** One request from Android's autofill, as the native side holds it. */
export interface VaultAutofillRequest {
  id: string;
  /** fill: this vault item, after unlock. pick: choose one. save: keep what was typed. */
  mode: VaultAutofillMode;
  /** What the screen asks for. */
  kind: 'login' | 'card' | 'code';
  recordId?: string;
  /** The site asking (a browser), or null for an app. */
  site: string | null;
  /** The app asking: its package, and its name to show. */
  app: string | null;
  appName: string | null;
  /** Vault item ids that fit the site or app, best first (the native rule, SiteMatch.kt). */
  matchIds: string[];
  /** For save: what the person typed. Held in this process only. */
  typed?: VaultAutofillValues;
}

/**
 * Text by box. A login: username, password, code. A card: number, holder, month, year, code, and when
 * saving, expiry as it was typed. The native side writes each the way its box wants it.
 */
export type VaultAutofillValues = Partial<
  Record<'username' | 'password' | 'code' | 'number' | 'holder' | 'month' | 'year' | 'expiry', string>
>;

interface Native {
  takePending(): Promise<VaultAutofillRequest | null>;
  finish(id: string, values: VaultAutofillValues | null): Promise<boolean>;
  openApp?(id: string): Promise<void>;
}

const ROUTE = 'VaultAutofill';
const native = (): Native | undefined =>
  Platform.OS === 'android' ? (NativeModules.OffgridVaultAutofill as Native | undefined) : undefined;

let navigator: OutsideRequestNavigator | null = null;
let current: string | null = null;

/** What fills a tapped suggestion when the vault is already open; null when the person is needed. */
type QuietFill = (request: VaultAutofillRequest) => VaultAutofillValues | null;
let quietFill: QuietFill | null = null;

/** The Vault feature answers tapped suggestions while it is open, so the app never shows. Returns the undo. */
export function registerQuietVaultFill(fill: QuietFill): () => void {
  quietFill = fill;
  return () => {
    if (quietFill === fill) quietFill = null;
  };
}

/** Show the waiting request, if any. Safe to call often: each request is taken once. */
export async function openPendingVaultAutofill(): Promise<void> {
  const module = native();
  if (!module?.takePending || !navigator?.isReady()) return;
  const request = await module.takePending();
  if (!request) return;
  // A request still open on screen is answered with nothing, so its caller is never left waiting.
  if (current) await finishVaultAutofill(current, null);
  const ready = request.mode === 'fill' ? quietFill?.(request) : null;
  if (ready) {
    await module.finish(request.id, ready);
    return;
  }
  await module.openApp?.(request.id);
  if (!navigator.hasRoute(ROUTE)) {
    // Without Pro: the other app's fields stay as they were; Vault's guide page says what it does.
    await module.finish(request.id, null);
    await appSettled();
    navigator.navigate('GuideTopic', { id: 'phone-vault' });
    return;
  }
  current = request.id;
  await appSettled();
  navigator.navigate(ROUTE, { request });
}

/** Answer the request: the values fill the other app; null leaves its fields as they were. */
export async function finishVaultAutofill(
  id: string,
  values: VaultAutofillValues | null,
): Promise<void> {
  const module = native();
  if (!module || current !== id) return;
  current = null;
  await module.finish(id, values).catch((cause: unknown) =>
    logger.warn(`[VaultAutofill] could not answer: ${cause instanceof Error ? cause.message : String(cause)}`),
  );
}

/** Watch for requests: on start, when the app comes to the front, and when Android sends one. */
export function startVaultAutofillEntry(appNavigator: OutsideRequestNavigator): () => void {
  const module = native();
  if (!module) return () => undefined;
  navigator = appNavigator;
  const open = (): void => {
    openPendingVaultAutofill().catch((cause: unknown) =>
      logger.warn(`[VaultAutofill] did not open: ${cause instanceof Error ? cause.message : String(cause)}`),
    );
  };
  const subs = [
    AppState.addEventListener('change', state => {
      if (state === 'active') open();
    }),
    new NativeEventEmitter(NativeModules.OffgridVaultAutofill).addListener('VaultAutofillRequested', open),
  ];
  open();
  return () => {
    subs.forEach(sub => sub.remove());
    navigator = null;
  };
}
