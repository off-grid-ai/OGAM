/**
 * Vault autofill: the phone's password AutoFill (iOS AutoFill & Passwords, Android Autofill) offering
 * logins from the Off Grid Vault in other apps and the browser.
 *
 * The native module `OffgridVaultAutofill` owns the system side. This file is the boundary:
 * - where the vault lives so the system's AutoFill can open it (iOS: the App Group container and a
 *   Keychain item shared with the AutoFill extension; elsewhere null, and the vault stays where it was);
 * - the list of logins the system shows before the vault opens: who and where, never a secret;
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
  setEnabled(enabled: boolean): Promise<void>;
  getServiceState?(): Promise<AutofillServiceState>;
  requestService?(): Promise<boolean>;
}

const native = (): NativeVaultAutofill | undefined =>
  NativeModules.OffgridVaultAutofill as NativeVaultAutofill | undefined;

/** The live logins, each with only its id, title, username and websites. Tombstones and other kinds are left out. */
export function toAutofillLogins(records: readonly VaultSyncRecord[]): AutofillLogin[] {
  return records.flatMap(record =>
    !record.deleted && record.item.kind === 'login'
      ? [
          {
            id: record.id,
            title: record.item.title,
            username: record.item.username,
            urls: [...record.item.urls],
          },
        ]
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

/** Give the system the current logins (no secrets), replacing what it held. */
export function publishAutofillLogins(records: readonly VaultSyncRecord[]): Promise<void> {
  return quietly('publish', () => native()?.replaceLogins(toAutofillLogins(records)));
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
