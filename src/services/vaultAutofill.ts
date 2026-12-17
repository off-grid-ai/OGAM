/**
 * Vault autofill: the phone's password AutoFill (iOS AutoFill & Passwords, Android Autofill) offering
 * logins from the Off Grid Vault in other apps and the browser.
 *
 * The native module `OffgridVaultAutofill` owns the system side. This file is the boundary:
 * - where the vault lives so the system's AutoFill can open it (iOS: the App Group container and a
 *   Keychain item shared with the AutoFill extension; elsewhere null, and the vault stays where it was);
 * - the list of logins and cards the system shows before the vault opens: who and where, or a card's
 *   name and last digits, never a secret;
 * - whether AutoFill may run at all (Pro is active on this phone).
 *
 * Every call is best effort: a phone without the module (an old build, a test) loses nothing but
 * AutoFill. Never log a login here.
 */
import { NativeModules } from 'react-native';
import type { VaultSyncRecord } from '@offgrid/sync';
import logger from '../utils/logger';

/** What the system may hold about a login before the vault opens. */
export interface AutofillLogin {
  id: string;
  title: string;
  username: string;
  urls: string[];
  /** It has a one-time code, for a screen that asks only for one. */
  hasCode: boolean;
}

/** What the system may hold about a card before the vault opens: never its number. */
export interface AutofillCard {
  id: string;
  title: string;
  /** The last four digits. */
  digits: string;
}

/** Where the vault is kept so the system's AutoFill can open it. */
export interface VaultAutofillStorage {
  /** The folder for vault.sealed. */
  directory: string;
  /** The Keychain service of the vault key. */
  keyService: string;
  /** The Keychain access group shared with the AutoFill extension. */
  keychainAccessGroup: string;
}

/** Whether the phone has password AutoFill, and whether Off Grid AI is the one it uses. */
export interface AutofillServiceState {
  supported: boolean;
  selected: boolean;
}

interface NativeVaultAutofill {
  getConstants?(): Partial<VaultAutofillStorage>;
  replaceLogins(logins: AutofillLogin[]): Promise<number>;
  /** Android only: iOS lets no other app fill a card at the payment field. */
  replaceCards?(cards: AutofillCard[]): Promise<number>;
  setEnabled(enabled: boolean): Promise<void>;
  getServiceState?(): Promise<AutofillServiceState>;
  requestService?(): Promise<boolean>;
}

const native = (): NativeVaultAutofill | undefined =>
  NativeModules.OffgridVaultAutofill as NativeVaultAutofill | undefined;

/** The live logins, each with only its id, title, username, websites and whether it has a code. Tombstones and other kinds are left out. */
function toAutofillLogins(records: readonly VaultSyncRecord[]): AutofillLogin[] {
  return records.flatMap(record =>
    !record.deleted && record.item.kind === 'login'
      ? [
          {
            id: record.id,
            title: record.item.title,
            username: record.item.username,
            urls: [...record.item.urls],
            hasCode: !!record.item.totpSecret,
          },
        ]
      : [],
  );
}

function toAutofillCards(records: readonly VaultSyncRecord[]): AutofillCard[] {
  return records.flatMap(record =>
    !record.deleted && record.item.kind === 'card' && record.item.number
      ? [{ id: record.id, title: record.item.title, digits: record.item.number.slice(-4) }]
      : [],
  );
}

/** Where to keep the vault for AutoFill, or null to keep it where it has always been. */
export function vaultAutofillStorage(): VaultAutofillStorage | null {
  const constants = native()?.getConstants?.();
  const { directory, keyService, keychainAccessGroup } = constants ?? {};
  return directory && keyService && keychainAccessGroup
    ? { directory, keyService, keychainAccessGroup }
    : null;
}

function quietly(what: string, work: () => Promise<unknown> | undefined): Promise<void> {
  return Promise.resolve()
    .then(work)
    .then(
      () => undefined,
      (error: unknown) => {
        logger.warn(
          `[VaultAutofill] ${what} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
}

/** Give the system the current logins and cards (no secrets), replacing what it held. */
export function publishAutofillLogins(records: readonly VaultSyncRecord[]): Promise<void> {
  return quietly('publish', async () => {
    const module = native();
    await module?.replaceLogins(toAutofillLogins(records));
    await module?.replaceCards?.(toAutofillCards(records));
  });
}

/** Let AutoFill run (Pro is active), or stop it and forget every login the system held. */
export function setVaultAutofillEnabled(enabled: boolean): Promise<void> {
  return quietly(enabled ? 'enable' : 'disable', () => native()?.setEnabled(enabled));
}

const NO_SERVICE: AutofillServiceState = { supported: false, selected: false };

/** Is Off Grid AI the phone's password AutoFill? Unknown reads as not supported. */
export async function autofillServiceState(): Promise<AutofillServiceState> {
  try {
    const state = await native()?.getServiceState?.();
    return state ? { supported: !!state.supported, selected: !!state.supported && !!state.selected } : NO_SERVICE;
  } catch (error) {
    logger.warn(`[VaultAutofill] state failed: ${error instanceof Error ? error.message : String(error)}`);
    return NO_SERVICE;
  }
}

/**
 * Ask the phone to use Off Grid AI for AutoFill: its own prompt where it has one (Android, iOS 18),
 * else its AutoFill settings. Resolves whether the request was shown.
 */
export async function requestAutofillService(): Promise<boolean> {
  try {
    return (await native()?.requestService?.()) === true;
  } catch (error) {
    logger.warn(`[VaultAutofill] request failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
