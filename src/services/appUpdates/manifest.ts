import nacl from 'tweetnacl';
import { decodeBase64, decodeUTF8 } from 'tweetnacl-util';

/**
 * The signed list of app releases for installs outside the stores:
 *   https://mobile-runtime.getoffgridai.co/android/app/manifest.json (+ .sig, ed25519, base64).
 * The signature is the trust: only a manifest signed with the key pinned in the app is read, and the
 * APK it names is then pinned by its sha256 (and its signing key, checked natively).
 */
export interface AppRelease {
  packageName: string;
  versionCode: number;
  versionName: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Percent of installs (0-100) offered this release; raise it to roll out further. */
  rollout: number;
}

/** Hosts an APK may come from: a signed typo still cannot send the app elsewhere. */
const APK_HOSTS: ReadonlySet<string> = new Set(['mobile-runtime.getoffgridai.co']);
const SHA256 = /^[0-9a-f]{64}$/;

function host(url: string): string | null {
  const match = /^https:\/\/([^/:?#]+)\//.exec(url);
  return match ? match[1] : null;
}

function toRelease(raw: unknown): AppRelease | null {
  const r = raw as Partial<Record<keyof AppRelease, unknown>> | null;
  if (!r || typeof r !== 'object') return null;
  const valid =
    typeof r.packageName === 'string' &&
    Number.isSafeInteger(r.versionCode) && (r.versionCode as number) > 0 &&
    typeof r.versionName === 'string' &&
    typeof r.url === 'string' && APK_HOSTS.has(host(r.url) ?? '') &&
    typeof r.sha256 === 'string' && SHA256.test(r.sha256) &&
    Number.isSafeInteger(r.bytes) && (r.bytes as number) > 0 &&
    typeof r.rollout === 'number' && r.rollout >= 0 && r.rollout <= 100;
  return valid ? (r as AppRelease) : null;
}

/** The releases of a manifest signed with `publicKeyBase64`. Throws when the signature or schema is wrong. */
export function verifyAppManifest(body: string, signatureBase64: string, publicKeyBase64: string): AppRelease[] {
  let valid = false;
  try {
    valid = nacl.sign.detached.verify(decodeUTF8(body), decodeBase64(signatureBase64.trim()), decodeBase64(publicKeyBase64));
  } catch {
    valid = false;
  }
  if (!valid) throw new Error('App update manifest signature does not match');
  const parsed = JSON.parse(body) as { schema?: unknown; releases?: unknown };
  if (parsed.schema !== 1 || !Array.isArray(parsed.releases)) throw new Error('Not a schema 1 app update manifest');
  return parsed.releases.map(toRelease).filter((r): r is AppRelease => r !== null);
}

/** The newest release for this package that is newer than `versionCode` and reaches `bucket` (0-99). */
export function chooseRelease(releases: AppRelease[], packageName: string, versionCode: number, bucket: number): AppRelease | null {
  return releases
    .filter(r => r.packageName === packageName && r.versionCode > versionCode && bucket < r.rollout)
    .sort((a, b) => b.versionCode - a.versionCode)[0] ?? null;
}
