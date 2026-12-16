const { withRelease, parseBadging } = require('../../../scripts/publish-app-update');

const r = (versionCode: number, rollout = 100) => ({ versionCode, rollout });

it('adds a release newest first and keeps the last three', () => {
  const manifest = { schema: 1, releases: [r(130), r(129), r(128)] };
  expect(withRelease(manifest, r(131)).releases.map((x: { versionCode: number }) => x.versionCode)).toEqual([131, 130, 129]);
});

it('republishing a version replaces it (a rollout change)', () => {
  expect(withRelease({ releases: [r(131, 10)] }, r(131, 50)).releases).toEqual([r(131, 50)]);
});

it('starts a manifest when there is none yet', () => {
  expect(withRelease(null, r(131))).toEqual({ schema: 1, releases: [r(131)] });
});

it('reads the package and version from aapt2', () => {
  expect(parseBadging("package: name='ai.offgridmobile' versionCode='1796375273' versionName='0.0.130' platformBuildVersionName='16'"))
    .toEqual({ packageName: 'ai.offgridmobile', versionCode: 1796375273, versionName: '0.0.130' });
  expect(() => parseBadging('nothing')).toThrow('aapt2 did not report the package');
});
