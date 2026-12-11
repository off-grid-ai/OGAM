import { Platform } from 'react-native';
import logger from '../../utils/logger';
import { readAppUpdateInfo } from '../appUpdates/native';

/**
 * Over-the-air JS updates (hot-updater, self-hosted on our Cloudflare account).
 *
 * A new JS bundle downloads in the background and runs from the next launch. The server sends only
 * bundles built for this binary's native fingerprint, each signed with our RSA key (checked by the
 * native side against the key in AndroidManifest.xml / Info.plist). A bundle that crashes before
 * its first render is dropped and the previous one runs again.
 *
 * Native changes never come this way: on Google Play and the App Store they ship as a store
 * release, and outside the stores as a new APK (services/appUpdates).
 */

/** Where the update server lives, and the client key it asks for (a public client key, not a secret). */
export const OTA_SOURCE = {
  baseURL: 'https://ota.getoffgridai.co',
  apiKey: 'k4PWjBPGoKJXGk3Pt7AchazmHzKd08TMh3WYCV-aKEQ',
};

/** Stores whose rules forbid an app updating itself, even its JS: Galaxy Store §1.1.8. */
const OTA_FORBIDDEN_INSTALLERS: ReadonlySet<string> = new Set(['com.sec.android.app.samsungapps']);

export type OtaOutcome = 'staged' | 'current' | 'failed' | 'off';

/** The part of hot-updater this service uses (an instance from HotUpdater.init). */
export interface OtaClient {
  checkForUpdate(options: { updateStrategy: 'fingerprint' }): Promise<{ updateBundle(): Promise<boolean> } | null>;
}

/**
 * True when this install may take OTA JS updates. Store rules decide, read from who installed the app.
 * @public Checked directly by the OTA tests.
 */
export async function otaAllowed(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const info = await readAppUpdateInfo();
  return !(info?.installer && OTA_FORBIDDEN_INSTALLERS.has(info.installer));
}

/**
 * Looks for a newer JS bundle for this binary and downloads it; it runs from the next launch.
 * Never throws: a failed check leaves the running bundle as it is.
 */
export async function checkOtaUpdate(client: OtaClient | null): Promise<OtaOutcome> {
  if (!client) return 'off';
  try {
    if (!(await otaAllowed())) return 'off';
    const update = await client.checkForUpdate({ updateStrategy: 'fingerprint' });
    if (!update) return 'current';
    const ready = await update.updateBundle();
    logger.log(`[OTA] ${ready ? 'a new JS bundle is ready for the next launch' : 'the new JS bundle did not download'}`);
    return ready ? 'staged' : 'failed';
  } catch (error) {
    logger.warn('[OTA] check failed:', error);
    return 'failed';
  }
}
