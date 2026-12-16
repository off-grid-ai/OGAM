/**
 * Over-the-air JS updates (hot-updater, self-hosted on our Cloudflare account).
 *
 * A JS bundle reaches only app builds whose native interface fingerprint matches (fingerprint.json),
 * is signed with our RSA bundle key (public key in AndroidManifest.xml and Info.plist), and rolls
 * back on its own when it crashes before first render. See docs/review/ota-updates/.
 *
 * The CLI reads Cloudflare credentials from .env.hotupdater (gitignored) or the environment; the
 * signing key from HOT_UPDATER_BUNDLE_SIGNING_KEY or the CLI's local secret store. Neither ever
 * reaches the app.
 */
import { d1Database, r2Storage } from '@hot-updater/cloudflare';
import { reactNativeCli } from '@hot-updater/react-native/adapter';
import { defineConfig, secret } from 'hot-updater';
import { apiKeys, insights, remoteConfig } from 'hot-updater/plugins';
import { existsSync } from 'node:fs';

if (existsSync('.env.hotupdater')) {
  process.loadEnvFile('.env.hotupdater');
}

const ACCOUNT_ID = '0693da34a224264a4ec10f07fc8336ae';

export default defineConfig({
  build: reactNativeCli({ enableHermes: true, entryFile: 'index.js' }),
  updateStrategy: 'fingerprint',
  fingerprint: {
    // Our own native modules live in the app's folders without codegen specs, so the fingerprint
    // engine would not see them change. Track their folders: any edit there needs a new binary.
    extraSources: {
      android: ['android/app/src/main/java', 'android/appupdate/src/main', 'pro/native'],
      ios: ['ios/OffgridMobile', 'pro/native', 'native/video'],
    },
  },
  // The public key lives only in the app target (not its extensions, which run no React Native).
  platform: {
    android: { androidManifestPaths: ['android/app/src/main/AndroidManifest.xml'] },
    ios: { infoPlistPaths: ['ios/OffgridMobile/Info.plist'] },
  },
  signing: secret('bundle-signing-key'),
  storage: r2Storage({
    bucketName: process.env.HOT_UPDATER_CLOUDFLARE_R2_BUCKET_NAME ?? 'offgrid-mobile-engine-packs',
    accountId: ACCOUNT_ID,
    credentials: {
      accessKeyId: secret('HOT_UPDATER_CLOUDFLARE_R2_ACCESS_KEY_ID'),
      secretAccessKey: secret('HOT_UPDATER_CLOUDFLARE_R2_SECRET_ACCESS_KEY'),
    },
  }),
  database: d1Database({
    databaseId: process.env.HOT_UPDATER_CLOUDFLARE_D1_DATABASE_ID ?? '',
    accountId: ACCOUNT_ID,
    cloudflareApiToken: secret('HOT_UPDATER_CLOUDFLARE_API_TOKEN'),
  }),
  plugins: [apiKeys(), insights(), remoteConfig()],
});
