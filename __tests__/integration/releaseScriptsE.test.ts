/** Real release scripts and Git repos. Store builds and hosted release APIs are external boundaries. */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const source = resolve(__dirname, '../..');
let root: string;
let mobile: string;
let shared: string;
let ogai: string;
let env: NodeJS.ProcessEnv;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
}

function save(cwd: string, name: string, contents: string) {
  writeFileSync(join(cwd, name), contents);
  git(cwd, 'add', name);
  git(cwd, 'commit', '-m', name);
}

function repository(name: string): string {
  const cwd = join(root, name);
  const origin = join(root, `${name}-origin.git`);
  mkdirSync(cwd);
  execFileSync('git', ['init', '--bare', origin], { env });
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Release fixture');
  git(cwd, 'config', 'user.email', 'release@example.test');
  git(cwd, 'remote', 'add', 'origin', origin);
  save(cwd, '.gitignore', 'build/\nnode_modules/\n');
  git(cwd, 'push', '-u', 'origin', 'main');
  return cwd;
}

function run(script: 'uat' | 'promote', args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [`scripts/${script}.sh`, ...args], {
    cwd: mobile, env: { ...env, ...extraEnv }, encoding: 'utf8',
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'offgrid-release-e-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  // A git hook exports GIT_DIR, GIT_INDEX_FILE and friends. Inherited, they point every fixture
  // command at the real repository (one push turned it bare), so the fixtures drop them.
  const outside = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
  env = { ...outside, PATH: `${bin}:${process.env.PATH}`, RELEASE_BRANCH: '', SLACK_WEBHOOK_URL: '', TESTFLIGHT_EXTERNAL_GROUPS: 'Fixture testers', ANDROID_HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  // No credentials or real uploads: these executables are the build/store/network boundary.
  // A Ruby new enough for fastlane (scripts/lib/ruby-path.sh), so the stub bundle below stays first on PATH
  // whatever Ruby this machine has.
  writeFileSync(join(bin, 'ruby'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const aab = 'android/app/build/outputs/bundle/release';
  writeFileSync(join(bin, 'bundle'), `#!/bin/sh
if [ "$3 $4" = "ios build" ]; then mkdir -p build; echo ipa > build/OffgridMobile.ipa; fi
if [ "$3 $4" = "android build" ]; then mkdir -p ${aab}; echo aab > ${aab}/app-release.aab; fi
`, { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nif [ "$2" = download ]; then exit 1; fi\necho "$*" >> "${join(root, 'gh-calls.log')}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'xcodebuild'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "Release fixture notes"\n', { mode: 0o755 });
  // The fixture's apps are one line of text, so this lists the models each brings, less the ones it says it lost.
  writeFileSync(join(bin, 'unzip'), `#!/bin/sh
for model in nsfw_384_xnnpack_fp32.pte all-MiniLM-L6-v2-Q8_0.gguf; do
  grep -q "without $model" "$2" || echo "assets/models/$model"
done
`, { mode: 0o755 });
  // apksigner is the signing boundary: it reports the release key unless a test writes another signer.
  const buildTools = join(root, 'build-tools', '36.0.0');
  mkdirSync(buildTools, { recursive: true });
  writeFileSync(join(root, 'signer-dn'), 'CN=Release Fixture, O=Off Grid AI\n');
  writeFileSync(join(buildTools, 'apksigner'), `#!/bin/sh\necho "Signer #1 certificate DN: $(cat '${join(root, 'signer-dn')}')"\n`, { mode: 0o755 });
  shared = repository('shared');
  ogai = repository('ogai-e');
  mobile = repository('mobile');
  mkdirSync(join(mobile, 'scripts/lib'), { recursive: true });
  mkdirSync(join(mobile, 'fastlane'));
  mkdirSync(join(mobile, 'ios/OffgridMobile.xcodeproj'), { recursive: true });
  for (const name of ['promote.sh', 'uat.sh', 'check-app-engines.sh', 'resolve-ogai-e-commit.sh', 'notify-slack-release.mjs', 'lib/version.js', 'lib/ruby-path.sh']) {
    cpSync(join(source, 'scripts', name), join(mobile, 'scripts', name));
  }
  writeFileSync(join(mobile, 'fastlane/Fastfile'), '# Native build boundary\n');
  mkdirSync(join(mobile, '.github'));
  writeFileSync(join(mobile, '.github/ogai-e-commit'), `${git(ogai, 'rev-parse', 'HEAD')}\n`);
  // OGAI-E's check opens the finished app; the fixture's apps are one line of text, naming what they lost.
  const engineCheck = join(mobile, 'node_modules/@ogai/react-native/scripts/check-app-engines.mjs');
  mkdirSync(join(engineCheck, '..'), { recursive: true });
  writeFileSync(engineCheck, `import { readFileSync } from 'node:fs';
const at = process.argv.indexOf('--needs');
for (const file of process.argv.slice(2, at)) {
  const lost = process.argv[at + 1].split(',').filter(id => readFileSync(file, 'utf8').includes('without ' + id));
  if (lost.length) { console.log('STOP: ' + lost); process.exit(1); }
}`);
  // Every beta release carries the APK, the AAB and the IPA, so a release is cut from a run of both
  // platforms. Gradle is the Android build boundary: it writes the APK the build reports.
  mkdirSync(join(mobile, 'android/app'), { recursive: true });
  writeFileSync(join(mobile, 'android/app/build.gradle'), 'versionCode 1\nversionName "0.0.1"\n');
  writeFileSync(join(mobile, 'android/gradlew'), '#!/bin/sh\nmkdir -p app/build/outputs/apk/release\necho apk > app/build/outputs/apk/release/app-release.apk\n', { mode: 0o755 });
  writeFileSync(join(mobile, 'ios/OffgridMobile.xcodeproj/project.pbxproj'), 'MARKETING_VERSION = 0.0.1;\nCURRENT_PROJECT_VERSION = 1;\n');
  writeFileSync(join(mobile, 'package.json'), `${JSON.stringify({ name: 'release-fixture', version: '0.0.1' }, null, 2)}\n`);
  mkdirSync(join(mobile, 'release-notes'));
  writeFileSync(join(mobile, 'release-notes/0.0.1.md'), 'Chats open right at your newest message.\n');
  writeFileSync(join(mobile, 'release-notes/0.0.1.play.txt'), 'Chats open right at your newest message.\n');
  git(mobile, 'add', '.');
  git(mobile, 'commit', '-m', 'Release fixture');
  git(mobile, 'push');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
  { app: 'Android', lost: 'stable-diffusion.cpp', file: 'android/gradlew', from: 'echo apk >' },
  { app: 'Android', lost: 'local-dream', file: 'android/gradlew', from: 'echo apk >' },
  { app: 'Android', lost: 'nsfw_384_xnnpack_fp32.pte', file: 'android/gradlew', from: 'echo apk >' },
  { app: 'iPhone', lost: 'nsfw_384_xnnpack_fp32.pte', file: '../bin/bundle', from: 'echo ipa >' },
  { app: 'iPhone', lost: 'stable-diffusion.cpp', file: '../bin/bundle', from: 'echo ipa >' },
  { app: 'iPhone', lost: 'core-ml-pictures', file: '../bin/bundle', from: 'echo ipa >' },
])('a beta whose $app app lost $lost stops before anything is uploaded or tagged', ({ app, lost, file, from }) => {
  const build = join(mobile, file);
  writeFileSync(build, readFileSync(build, 'utf8').replace(from, `echo app without ${lost} >`));
  if (file === 'android/gradlew') {
    git(mobile, 'commit', '-qam', 'A build that loses an engine');
    git(mobile, 'push');
  }
  markLive();
  const result = run('uat', []);
  expect(result.status).not.toBe(0);
  expect(result.stdout + result.stderr).toContain(`An engine is missing from the ${app} app`);
  expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.2-beta.1')).toBe('');
});

it('M2: publishes the tested tag when main is ahead, without changing main', () => {
  const beta = git(mobile, 'rev-parse', 'HEAD');
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  save(mobile, 'later.txt', 'Later work');
  git(mobile, 'push', '--tags', 'origin', 'main');
  const main = git(mobile, 'rev-parse', 'HEAD');
  const result = run('promote', ['v0.0.1-beta.1']);
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  expect(result.status).toBe(0);
  expect(git(join(root, 'mobile-origin.git'), 'rev-parse', 'refs/heads/main')).toBe(main);
  expect(git(join(root, 'mobile-origin.git'), 'rev-parse', 'refs/tags/v0.0.1^{}')).toBe(beta);
});

it('M2: refuses a beta that is not an ancestor of origin/main', () => {
  save(mobile, 'unreleased.txt', 'Unreleased work');
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  const result = run('promote', ['v0.0.1-beta.1']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('NOT on origin/main');
  expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.1')).toBe('');
});

it('refuses to promote without the notes people will read, and tags nothing', () => {
  git(mobile, 'rm', '-q', 'release-notes/0.0.1.play.txt');
  git(mobile, 'commit', '-m', 'No Play notes');
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  git(mobile, 'push', '--tags', 'origin', 'main');
  const result = run('promote', ['v0.0.1-beta.1']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('Missing release-notes/0.0.1.play.txt');
  expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.1')).toBe('');
});

it('refuses store notes that are a commit list, and tags nothing', () => {
  save(mobile, 'release-notes/0.0.1.md', '- Guide: a new question clears an earlier failure (708f05f62)\n');
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  git(mobile, 'push', '--tags', 'origin', 'main');
  const result = run('promote', ['v0.0.1-beta.1']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('commit hashes');
  expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.1')).toBe('');
});

describe('the published engine packs, checked by the OGAI-E commit the beta was built with', () => {
  /** OGAI-E at a commit whose check says what `answer` says, and a beta of the app that names that commit. */
  function betaBuiltWith(answer: string) {
    mkdirSync(join(ogai, 'packages/react-native/scripts'), { recursive: true });
    save(ogai, 'packages/react-native/scripts/check-engine-packs.mjs', answer);
    git(ogai, 'push');
    const built = git(ogai, 'rev-parse', 'HEAD');
    // OGAI-E moves on; the beta keeps the commit it was built with.
    save(ogai, 'packages/react-native/scripts/check-engine-packs.mjs', 'throw new Error("a later OGAI-E");');
    git(ogai, 'push');
    save(mobile, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/react-native': { version: '0.83.1' } } }));
    git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', `Beta\n\nBuild: 100\nShared: ${built}\nOGAI-E: ${built}`);
    git(mobile, 'push', '--tags', 'origin', 'main');
    return run('promote', ['v0.0.1-beta.1'], { OGAI_E_REMOTE: join(root, 'ogai-e-origin.git') });
  }

  it('promotes when they fit, and tells the check which React Native the beta has', () => {
    const result = betaBuiltWith('if (process.argv.slice(2).join(" ") !== "--react-native 0.83.1") process.exit(1); console.log("packs fit");');
    if (result.status !== 0) throw new Error(result.stdout + result.stderr);
    expect(result.stdout).toContain('packs fit');
  });

  it('releases nothing when they do not', () => {
    const result = betaBuiltWith('console.error("too old"); process.exit(1);');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('Nothing was released');
    expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.1')).toBe('');
  });
});

/**
 * GitHub is the store boundary: the beta prerelease holds the tested APK, AAB and IPA, and
 * `release view` answers whether v<version> already exists.
 */
function githubWithTestedBuilds(releaseExists: boolean) {
  writeFileSync(join(root, 'bin', 'gh'), `#!/bin/sh
echo "$*" >> "${join(root, 'gh-calls.log')}"
if [ "$2" = download ]; then
  for ext in apk aab ipa; do echo "$ext" > "$5/OffgridMobile-0.0.1-beta.1.$ext"; done
  exit 0
fi
if [ "$2" = view ] && [ "$3" = v0.0.1 ]; then ${releaseExists ? 'exit 0' : 'exit 1'}; fi
exit 0
`, { mode: 0o755 });
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  git(mobile, 'push', '--tags', 'origin', 'main');
}

const githubCalls = () => readFileSync(join(root, 'gh-calls.log'), 'utf8');
const testedBuilds = /OffgridMobile-0\.0\.1-beta\.1\.aab .*OffgridMobile-0\.0\.1-beta\.1\.apk .*OffgridMobile-0\.0\.1-beta\.1\.ipa/;

it('the GitHub release carries the tested APK, AAB and IPA, and a GitHub-only run ends in success', () => {
  githubWithTestedBuilds(false);
  const result = run('promote', ['v0.0.1-beta.1', '--github']);
  expect(result.status).toBe(0);
  const create = githubCalls().split('\n').find(line => line.startsWith('release create v0.0.1 '));
  expect(create).toMatch(testedBuilds);
  expect(create).toContain('--latest');
});

it('a re-run attaches the tested builds to the release that already exists', () => {
  githubWithTestedBuilds(true);
  const result = run('promote', ['v0.0.1-beta.1', '--github']);
  expect(result.status).toBe(0);
  const upload = githubCalls().split('\n').find(line => line.startsWith('release upload v0.0.1 '));
  expect(upload).toMatch(testedBuilds);
  expect(upload).toContain('--clobber');
  expect(githubCalls()).not.toContain('release create v0.0.1 ');
});

// Nothing listens on port 9, so the real notifier tries to post and logs that it did.
const slack = { SLACK_WEBHOOK_URL: 'http://127.0.0.1:9/' };

it('the run that creates the release announces it in Slack', () => {
  githubWithTestedBuilds(false);
  const result = run('promote', ['v0.0.1-beta.1', '--github'], slack);
  expect(result.status).toBe(0);
  expect(result.stdout + result.stderr).toContain('[slack-release]');
});

it('a re-run does not announce the same release in Slack again', () => {
  githubWithTestedBuilds(true);
  const result = run('promote', ['v0.0.1-beta.1', '--github'], slack);
  expect(result.status).toBe(0);
  expect(result.stdout + result.stderr).not.toContain('[slack-release]');
  expect(result.stdout).toContain('not posting again');
});

it('a copy of the script outside the checkout releases the checkout named by PROMOTE_ROOT', () => {
  githubWithTestedBuilds(false);
  const outside = join(root, 'main-script');
  mkdirSync(outside);
  cpSync(join(mobile, 'scripts/promote.sh'), join(outside, 'promote.sh'));
  const result = spawnSync('bash', [join(outside, 'promote.sh'), 'v0.0.1-beta.1', '--github'], {
    cwd: outside, env: { ...env, PROMOTE_ROOT: mobile }, encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  expect(git(join(root, 'mobile-origin.git'), 'tag', '-l', 'v0.0.1')).toBe('v0.0.1');
  expect(githubCalls()).toMatch(testedBuilds);
});

it('an Android-only run ends in success after naming its one manual step', () => {
  githubWithTestedBuilds(false);
  const result = run('promote', ['v0.0.1-beta.1', '--android']);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Play Console');
  expect(result.stdout).not.toContain('App Store Connect');
});

it('M3: refuses a clean local commit ahead of origin/main', () => {
  save(mobile, 'unreleased.txt', 'Unreleased work');
  const result = run('uat', ['--ios']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('HEAD must equal origin/main');
});

it('M3: refuses a clean checkout behind the current origin/main', () => {
  const oldHead = git(mobile, 'rev-parse', 'HEAD');
  save(mobile, 'later.txt', 'New main');
  git(mobile, 'push');
  git(mobile, 'checkout', '--detach', oldHead);
  const result = run('uat', ['--ios']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('HEAD must equal origin/main');
});

it('M4: refuses dirty shared source', () => {
  writeFileSync(join(shared, 'untracked.txt'), 'Uncommitted shared change');
  const result = run('uat', ['--ios']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('../shared is dirty');
});

it('refuses an iOS beta with no TestFlight external group before it builds anything', () => {
  const result = run('uat', ['--ios'], { TESTFLIGHT_EXTERNAL_GROUPS: '' });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('TESTFLIGHT_EXTERNAL_GROUPS is not set');
  expect(existsSync(join(mobile, 'build/OffgridMobile.ipa'))).toBe(false);
});

it('refuses an iOS beta whose group list names no group (",,") before it builds anything', () => {
  const result = run('uat', ['--ios'], { TESTFLIGHT_EXTERNAL_GROUPS: ' , ,' });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('names no group');
  expect(existsSync(join(mobile, 'build/OffgridMobile.ipa'))).toBe(false);
});

describe('the OGAI-E commit a beta is built with', () => {
  const pin = (commit: string) => { save(mobile, '.github/ogai-e-commit', commit); git(mobile, 'push'); };
  const refusal = () => {
    const result = run('uat', ['--ios']);
    expect(result.status).not.toBe(0);
    return result.stdout;
  };

  it('is the one the app pins: a dirty checkout, or one that moved on, stops the beta', () => {
    writeFileSync(join(ogai, 'untracked.txt'), 'Uncommitted engine change');
    expect(refusal()).toContain('../ogai-e is dirty');
    rmSync(join(ogai, 'untracked.txt'));
    const pinned = git(ogai, 'rev-parse', 'HEAD');
    save(ogai, 'later.txt', 'A later OGAI-E');
    git(ogai, 'push');
    expect(refusal()).toContain(`../ogai-e must be at the pinned commit ${pinned}`);
  });

  it('has to be on GitHub', () => {
    save(ogai, 'local.txt', 'Not pushed');
    pin(`${git(ogai, 'rev-parse', 'HEAD')}\n`);
    expect(refusal()).toContain('is not on GitHub');
  });

  it('has to be named, in full', () => {
    pin('main\n');
    expect(refusal()).toContain('must hold one full 40-character commit');
    git(mobile, 'rm', '-q', '.github/ogai-e-commit');
    git(mobile, 'commit', '-qm', 'No pin');
    git(mobile, 'push');
    expect(refusal()).toContain('.github/ogai-e-commit is missing');
  });
});

it('M4: refuses a clean shared commit that differs from origin/main', () => {
  save(shared, 'unreleased.txt', 'Unreleased shared change');
  const result = run('uat', ['--ios']);
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain('../shared HEAD must equal origin/main');
});

/** 0.0.1 is live: promote.sh pushed its plain tag, so the next beta is of 0.0.2. */
function markLive() {
  git(mobile, 'tag', 'v0.0.1');
  git(mobile, 'push', 'origin', 'v0.0.1');
}

it('a second cut of a version not yet promoted is its next beta, not a new version', () => {
  // Ali, 2026-11-10: the second beta of an unreleased 0.0.123 shipped as 0.0.124-beta.1.
  git(mobile, 'tag', '-a', 'v0.0.1-beta.1', '-m', 'Beta\n\nBuild: 100');
  git(mobile, 'push', 'origin', 'v0.0.1-beta.1');
  const result = run('uat', []);
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  const create = readFileSync(join(root, 'gh-calls.log'), 'utf8').split('\n').find(line => line.startsWith('release create'));
  expect(create).toContain('v0.0.1-beta.2');
});

it('attaches the APK, AAB and IPA to the GitHub prerelease', () => {
  markLive();
  const result = run('uat', []);
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  const create = readFileSync(join(root, 'gh-calls.log'), 'utf8').split('\n').find(line => line.startsWith('release create'));
  expect(create).toContain('v0.0.2-beta.1');
  for (const file of ['apk', 'aab', 'ipa']) expect(create).toContain(`OffgridMobile-0.0.2-beta.1.${file}`);
});

it('refuses an APK signed with the debug key, and releases nothing', () => {
  // 0.0.136-beta.1 was signed with the debug key: Android refused it as an update ("App not installed").
  markLive();
  writeFileSync(join(root, 'signer-dn'), 'C=US, O=Android, CN=Android Debug\n');
  const result = run('uat', []);
  expect(result.status).not.toBe(0);
  expect(result.stdout + result.stderr).toContain('signed with the debug key');
  const calls = existsSync(join(root, 'gh-calls.log')) ? readFileSync(join(root, 'gh-calls.log'), 'utf8') : '';
  expect(calls).not.toContain('release create');
});

it('a release branch builds against the shared branch it names, and the tag records that commit', () => {
  // release/balance needs shared's release/balance (type scale) before it is on shared main.
  git(shared, 'checkout', '-b', 'release/candidate');
  save(shared, 'tokens.txt', 'Type scale for the release');
  git(shared, 'push', '-u', 'origin', 'release/candidate');
  git(mobile, 'checkout', '-b', 'release/candidate');
  git(mobile, 'push', '-u', 'origin', 'release/candidate');
  markLive();
  const result = run('uat', [], { RELEASE_BRANCH: 'release/candidate', SHARED_BRANCH: 'release/candidate' });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  const annotation = git(join(root, 'mobile-origin.git'), 'for-each-ref', 'refs/tags/v0.0.2-beta.1', '--format=%(contents)');
  expect(annotation).toContain(`Shared: ${git(shared, 'rev-parse', 'HEAD')}`);
});

it('refuses a shared checkout that is not at the shared branch it names', () => {
  git(shared, 'checkout', '-b', 'release/candidate');
  git(shared, 'push', '-u', 'origin', 'release/candidate');
  save(shared, 'local.txt', 'Not pushed');
  markLive();
  const result = run('uat', [], { SHARED_BRANCH: 'release/candidate' });
  expect(result.status).not.toBe(0);
  expect(result.stdout + result.stderr).toContain('origin/release/candidate');
});

it.each(['', 'release/candidate'])('M3/M4: records shared source in the beta tag (explicit branch: %s)', branch => {
  if (branch) {
    git(mobile, 'checkout', '-b', branch);
    git(mobile, 'push', '-u', 'origin', branch);
    save(mobile, 'candidate.txt', 'Explicit release branch');
  }
  markLive();
  const result = run('uat', [], { RELEASE_BRANCH: branch });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  expect(result.status).toBe(0);
  const annotation = git(join(root, 'mobile-origin.git'), 'for-each-ref', 'refs/tags/v0.0.2-beta.1', '--format=%(contents)');
  expect(annotation).toMatch(/Build: \d+\nShared: [a-f0-9]{40}\nOGAI-E: [a-f0-9]{40}/);
  expect(annotation).toContain(`OGAI-E: ${git(ogai, 'rev-parse', 'HEAD')}`);
  expect(annotation).toContain(`Shared: ${git(shared, 'rev-parse', 'HEAD')}`);
});
