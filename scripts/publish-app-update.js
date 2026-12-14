#!/usr/bin/env node
/**
 * Publishes an Off Grid AI APK as a self-update for website and GitHub installs
 * (src/services/appUpdates). Uploads the APK to R2, then the signed manifest that points at it:
 *   https://mobile-runtime.getoffgridai.co/android/app/manifest.json (+ .sig)
 *
 *   node scripts/publish-app-update.js <ai.offgridmobile APK> [--rollout 100] [--dry-run]
 *
 * Signing key: APP_UPDATE_SIGNING_KEY (base64 ed25519 secret key) or
 * ~/.config/offgrid/ota/app-update-ed25519.json. Upload: wrangler, with CLOUDFLARE_API_TOKEN in CI
 * or the local wrangler login. Rollback: Android cannot downgrade, so publish a new versionCode
 * built from the last good commit; --rollout 0 on a bad one stops it reaching more phones.
 */
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUCKET = 'offgrid-mobile-engine-packs';
const BASE_URL = 'https://mobile-runtime.getoffgridai.co';
const PREFIX = 'android/app';
const PACKAGE = 'ai.offgridmobile';
const KEEP = 3;

/** The manifest with `release` added (replacing one of the same versionCode), newest first, KEEP kept. */
function withRelease(manifest, release) {
  const others = (manifest && Array.isArray(manifest.releases) ? manifest.releases : []).filter(
    r => r.versionCode !== release.versionCode,
  );
  return { schema: 1, releases: [release, ...others].sort((a, b) => b.versionCode - a.versionCode).slice(0, KEEP) };
}

/** package, versionCode and versionName from `aapt2 dump badging` output. */
function parseBadging(text) {
  const match = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(text);
  if (!match) throw new Error('aapt2 did not report the package');
  return { packageName: match[1], versionCode: Number(match[2]), versionName: match[3] };
}

function signingKey() {
  const fromEnv = process.env.APP_UPDATE_SIGNING_KEY;
  if (fromEnv) return fromEnv.trim();
  const file = path.join(os.homedir(), '.config/offgrid/ota/app-update-ed25519.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).secretKey;
}

function aapt2() {
  const tools = path.join(process.env.ANDROID_HOME || path.join(os.homedir(), 'Android/Sdk'), 'build-tools');
  const latest = fs.readdirSync(tools).sort().reverse()[0];
  return path.join(tools, latest, 'aapt2');
}

const R2_ENDPOINT = 'https://0693da34a224264a4ec10f07fc8336ae.r2.cloudflarestorage.com';

/** The R2 S3 keys, when this machine has them (CI: the same secrets the OTA server uses). */
function r2Keys() {
  const id = process.env.R2_ACCESS_KEY_ID || process.env.HOT_UPDATER_CLOUDFLARE_R2_ACCESS_KEY_ID;
  const secret = process.env.R2_SECRET_ACCESS_KEY || process.env.HOT_UPDATER_CLOUDFLARE_R2_SECRET_ACCESS_KEY;
  return id && secret ? { AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret, AWS_DEFAULT_REGION: 'auto' } : null;
}

/**
 * Uploads with the S3 API (multipart, any size) when R2 keys are set; otherwise with wrangler,
 * whose single upload stops near 300 MB, too small for a universal APK.
 */
function put(key, file, contentType) {
  const keys = r2Keys();
  if (keys) {
    execFileSync(
      'aws',
      ['s3', 'cp', file, `s3://${BUCKET}/${key}`, '--endpoint-url', R2_ENDPOINT, '--content-type', contentType],
      { stdio: 'inherit', env: { ...process.env, ...keys } },
    );
    return;
  }
  execFileSync(
    'npx',
    ['--yes', 'wrangler@4', 'r2', 'object', 'put', `${BUCKET}/${key}`, '--file', file, '--content-type', contentType, '--remote'],
    { stdio: 'inherit' },
  );
}

async function main(argv) {
  const apk = argv[0];
  const rolloutAt = argv.indexOf('--rollout');
  const rollout = rolloutAt >= 0 ? Number(argv[rolloutAt + 1]) : 100;
  const dryRun = argv.includes('--dry-run');
  if (!apk || !fs.existsSync(apk) || !(rollout >= 0 && rollout <= 100)) {
    throw new Error('Usage: publish-app-update.js <apk> [--rollout 0-100] [--dry-run]');
  }
  const badging = parseBadging(execFileSync(aapt2(), ['dump', 'badging', apk], { encoding: 'utf8' }));
  if (badging.packageName !== PACKAGE) {
    throw new Error(`${badging.packageName} is not ${PACKAGE}: only website and GitHub builds update themselves`);
  }

  const bytes = fs.readFileSync(apk);
  const key = `${PREFIX}/OffgridMobile-v${badging.versionName}-${badging.versionCode}.apk`;
  const release = {
    ...badging,
    url: `${BASE_URL}/${key}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    rollout,
  };
  const current = await fetch(`${BASE_URL}/${PREFIX}/manifest.json`, { cache: 'no-store' });
  // Only a missing manifest starts a new one; any other failure would drop the earlier releases.
  if (!current.ok && current.status !== 404) {
    throw new Error(`Could not read the current manifest (HTTP ${current.status}); nothing published.`);
  }
  const body = JSON.stringify(withRelease(current.ok ? await current.json() : null, release), null, 2);

  const nacl = require('tweetnacl');
  const { decodeBase64, decodeUTF8, encodeBase64 } = require('tweetnacl-util');
  const signature = encodeBase64(nacl.sign.detached(decodeUTF8(body), decodeBase64(signingKey())));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-update-'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), body);
  fs.writeFileSync(path.join(dir, 'manifest.json.sig'), signature);
  console.log(body);
  if (dryRun) return;
  put(key, apk, 'application/vnd.android.package-archive');
  put(`${PREFIX}/manifest.json`, path.join(dir, 'manifest.json'), 'application/json');
  put(`${PREFIX}/manifest.json.sig`, path.join(dir, 'manifest.json.sig'), 'text/plain');
  console.log(`Published ${badging.versionName} (${badging.versionCode}) to ${rollout}% of website and GitHub installs.`);
}

module.exports = { withRelease, parseBadging };

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}
