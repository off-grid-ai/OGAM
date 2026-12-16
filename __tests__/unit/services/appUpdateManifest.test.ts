import nacl from 'tweetnacl';
import { decodeUTF8, encodeBase64 } from 'tweetnacl-util';
import { chooseRelease, verifyAppManifest, type AppRelease } from '../../../src/services/appUpdates/manifest';

const keys = nacl.sign.keyPair();
const pub = encodeBase64(keys.publicKey);
const sign = (body: string) => encodeBase64(nacl.sign.detached(decodeUTF8(body), keys.secretKey));
const base: AppRelease = {
  packageName: 'ai.offgridmobile', versionCode: 132, versionName: '0.0.132',
  url: 'https://mobile-runtime.getoffgridai.co/android/app/a.apk', sha256: 'a'.repeat(64), bytes: 10, rollout: 100,
};
const body = (releases: unknown[], schema: unknown = 1) => JSON.stringify({ schema, releases });

it('reads the releases of a manifest signed with the pinned key', () => {
  const text = body([base]);
  expect(verifyAppManifest(text, sign(text), pub)).toEqual([base]);
});

it('refuses a manifest whose signature does not match, or is not even base64', () => {
  const text = body([base]);
  expect(() => verifyAppManifest(text, sign(body([])), pub)).toThrow('signature does not match');
  expect(() => verifyAppManifest(text, '%%%', pub)).toThrow('signature does not match');
});

it('refuses a signed manifest of another schema', () => {
  const v2 = body([base], 2);
  expect(() => verifyAppManifest(v2, sign(v2), pub)).toThrow('Not a schema 1');
  const noList = JSON.stringify({ schema: 1 });
  expect(() => verifyAppManifest(noList, sign(noList), pub)).toThrow('Not a schema 1');
});

it.each([
  ['an APK from another host', { url: 'https://example.com/a.apk' }],
  ['an APK over http', { url: 'http://mobile-runtime.getoffgridai.co/a.apk' }],
  ['a bad sha256', { sha256: 'xyz' }],
  ['no version code', { versionCode: 0 }],
  ['no size', { bytes: 0 }],
  ['a rollout over 100', { rollout: 101 }],
  ['a rollout under 0', { rollout: -1 }],
  ['no version name', { versionName: 5 }],
  ['no package', { packageName: undefined }],
])('drops a release with %s', (_case, over) => {
  const text = body([{ ...base, ...over }, null, 'x']);
  expect(verifyAppManifest(text, sign(text), pub)).toEqual([]);
});

it('chooses the newest newer release of this package that reaches this bucket', () => {
  const releases = [
    base,
    { ...base, versionCode: 133, rollout: 20 },
    { ...base, versionCode: 140, packageName: 'co.getoffgridai' },
    { ...base, versionCode: 120 },
  ];
  expect(chooseRelease(releases, 'ai.offgridmobile', 131, 10)?.versionCode).toBe(133);
  expect(chooseRelease(releases, 'ai.offgridmobile', 131, 50)?.versionCode).toBe(132);
  expect(chooseRelease(releases, 'ai.offgridmobile', 133, 10)).toBeNull();
});
