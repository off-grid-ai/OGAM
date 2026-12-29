/**
 * scripts/uat.sh's stages, which the parallel nightly runs one job at a time.
 *
 * SPEC: `--plan` names the next beta and changes nothing: the version is the next patch of package.json
 * once that version is live (its plain tag exists), else package.json's own version,
 * N is one past the last `v<version>-beta.<N>` tag, the store build number is a timestamp, and the
 * shared commit is ../shared's HEAD. It prints them as KEY=VALUE and appends them to $GITHUB_OUTPUT,
 * writes the notes where UAT_NOTES_OUT says, and pushes, commits and tags nothing. A later stage
 * without the plan's values refuses to run. The GitHub release says which Android copy to install, since our APK
 * cannot install over Google Play's. The notes leave out a commit that touches only tests, CI, docs or
 * the release scripts: a tester cannot see it. A push hook's GIT_DIR never reaches the sandbox's git, so the
 * repo being pushed is never touched.
 *
 * The real script runs in a sandbox: throwaway git remotes stand in for GitHub (the network boundary).
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const UAT = path.join(__dirname, '../../scripts/uat.sh');
// A pre-push hook exports GIT_DIR and friends; passed on, they point git at this repo, not the temp one.
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...hostEnv, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

/** A repository with one commit on main, pushed to a bare remote it tracks as origin. */
function repo(dir: string, files: Record<string, string>) {
  const remote = `${dir}.git`;
  git(path.dirname(dir), 'init', '-q', '--bare', '-b', 'main', remote);
  git(path.dirname(dir), 'init', '-q', '-b', 'main', dir);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'start');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  return remote;
}

function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'uat-plan-'));
  const mobile = path.join(base, 'mobile');
  const remote = repo(mobile, {
    'package.json': JSON.stringify({ name: 'm', version: '0.0.119' }),
    'scripts/uat.sh': fs.readFileSync(UAT, 'utf8'),
    // uat.sh sources it to find a Ruby new enough for fastlane.
    'scripts/lib/ruby-path.sh': fs.readFileSync(path.join(path.dirname(UAT), 'lib/ruby-path.sh'), 'utf8'),
    '.gitignore': '',
  });
  // 0.0.119 is live (promote.sh pushed its plain tag), so the plan targets 0.0.120. Earlier betas of
  // it: the plan takes the one after the highest.
  git(mobile, 'tag', 'v0.0.119');
  git(mobile, 'tag', 'v0.0.120-beta.1');
  git(mobile, 'tag', 'v0.0.120-beta.3');
  git(mobile, 'push', '-q', 'origin', '--tags');
  repo(path.join(base, 'shared'), { 'README.md': 'shared' });
  return { base, mobile, remote };
}

// No claude on PATH: the notes take the grouped commit list, so the run is the same everywhere.
const PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
const run = (cwd: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync('bash', ['scripts/uat.sh', ...args], { cwd, encoding: 'utf8', env: { HOME: os.tmpdir(), PATH, ...env } });

it('a push hook\'s GIT_DIR never reaches the sandbox: the repo being pushed is untouched', () => {
  const pushed = fs.mkdtempSync(path.join(os.tmpdir(), 'uat-pushed-'));
  git(pushed, 'init', '-q', '-b', 'main');
  const config = path.join(pushed, '.git', 'config');
  const before = fs.readFileSync(config, 'utf8');
  const hookEnv = { GIT_DIR: path.join(pushed, '.git'), GIT_WORK_TREE: pushed, GIT_INDEX_FILE: path.join(pushed, '.git', 'index') };
  Object.assign(process.env, hookEnv);
  try {
    const { mobile } = sandbox();
    expect(git(mobile, 'status', '--porcelain')).toBe('');
  } finally {
    for (const key of Object.keys(hookEnv)) delete process.env[key];
  }
  expect(fs.readFileSync(config, 'utf8')).toBe(before);
  expect(git(pushed, 'config', '--get', 'core.bare')).toBe('false');
});

it('parses', () => {
  expect(spawnSync('bash', ['-n', UAT]).status).toBe(0);
});

it('--plan names the next beta, writes the notes and outputs, and changes nothing', () => {
  const { base, mobile, remote } = sandbox();
  const output = path.join(base, 'github-output');
  const notes = path.join(base, 'notes.md');
  const before = { head: git(mobile, 'rev-parse', 'HEAD'), tags: git(remote, 'tag', '-l') };

  const result = run(mobile, ['--plan', '--android'], { GITHUB_OUTPUT: output, UAT_NOTES_OUT: notes });
  expect(result.status).toBe(0);

  const plan = Object.fromEntries(
    fs.readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=') as [string, string]),
  );
  expect(plan.UAT_VERSION).toBe('0.0.120');
  expect(plan.UAT_BETA_N).toBe('4');
  expect(Number(plan.UAT_BUILD_NUMBER)).toBeGreaterThan(1_700_000_000);
  expect(plan.UAT_SHARED_SHA).toBe(git(path.join(base, 'shared'), 'rev-parse', 'HEAD'));
  expect(result.stdout).toContain('UAT_VERSION=0.0.120');
  expect(fs.readFileSync(notes, 'utf8')).toContain('0.0.120-beta.4');

  // Nothing moved: no commit, no tag, no push, and the tree is as it was.
  expect(git(mobile, 'rev-parse', 'HEAD')).toBe(before.head);
  expect(git(remote, 'tag', '-l')).toBe(before.tags);
  expect(git(mobile, 'status', '--porcelain')).toBe('');
});

it('the GitHub release says which Android copy to install, after the lead line and before the changes', () => {
  const { base, mobile } = sandbox();
  const write = (name: string, text: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, text, { mode });
  };
  write(path.join(mobile, 'scripts/lib/version.js'), fs.readFileSync(path.join(path.dirname(UAT), 'lib/version.js'), 'utf8'));
  write(path.join(mobile, 'android/app/build.gradle'), 'versionCode 1\nversionName "0.0.119"\n');
  write(path.join(mobile, 'ios/OffgridMobile.xcodeproj/project.pbxproj'), 'CURRENT_PROJECT_VERSION = 1;\nMARKETING_VERSION = 0.0.119;\n');
  write(path.join(mobile, '.gitignore'), 'build/\n*.apk\n*.aab\n*.ipa\n');
  git(mobile, 'add', '-A');
  git(mobile, 'commit', '-q', '-m', 'app files');
  git(mobile, 'push', '-q', 'origin', 'main');
  for (const built of ['android/app/build/outputs/apk/release/app-release.apk', 'android/app/build/outputs/bundle/release/app-release.aab', 'build/OffgridMobile.ipa']) {
    write(path.join(mobile, built), 'built');
  }
  // GitHub is the network boundary: this gh keeps the notes it is given.
  const published = path.join(base, 'published.md');
  write(path.join(base, 'bin/gh'), `#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = --notes-file ] && cp "$2" "${published}"; shift; done\n`, 0o755);
  write(path.join(base, 'notes.md'), '[Watch](https://example.com/film.mp4)\n\n## Chat\n- Faster\n');

  const result = run(mobile, ['--finalize'], {
    PATH: `${path.join(base, 'bin')}:${PATH}`,
    UAT_VERSION: '0.0.120', UAT_BETA_N: '4', UAT_BUILD_NUMBER: '1800000000', UAT_NOTES: path.join(base, 'notes.md'),
    UAT_SHARED_SHA: git(path.join(base, 'shared'), 'rev-parse', 'HEAD').trim(),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  });
  expect(result.stderr + result.stdout).toContain('shipped');
  const notes = fs.readFileSync(published, 'utf8');
  const at = (text: string) => { expect(notes).toContain(text); return notes.indexOf(text); };
  expect(at('[Watch]')).toBeLessThan(at('## Android: which copy to install'));
  expect(at("can't install over it")).toBeLessThan(at('## Chat'));
  expect(notes).toContain("Please don't uninstall");
  expect(at('- Faster')).toBeLessThan(at('Build: 1800000000'));
});

it('the notes leave out commits a tester cannot see', () => {
  const { base, mobile } = sandbox();
  const commit = (subject: string, ...files: string[]) => {
    for (const name of files) {
      fs.mkdirSync(path.dirname(path.join(mobile, name)), { recursive: true });
      fs.writeFileSync(path.join(mobile, name), subject);
    }
    git(mobile, 'add', '-A');
    git(mobile, 'commit', '-q', '-m', subject);
  };
  commit('The fake engine answers again', '__tests__/unit/a.test.ts');
  commit('An Android test waits', 'android/app/src/test/java/ATest.kt', 'ios/OffgridMobileTests/ATests.swift');
  commit('CI counts the layout job', '.github/workflows/ci.yml', 'scripts/release.sh');
  commit('README links the engine', 'README.md', 'docs/a.md');
  commit('Pictures save to Photos', 'src/save.ts', '__tests__/unit/save.test.ts');
  commit('Clips stop within a second', 'scripts/video/stop.patch');
  git(mobile, 'push', '-q', 'origin', 'main');

  const notes = path.join(base, 'notes.md');
  expect(run(mobile, ['--plan', '--android'], { UAT_NOTES_OUT: notes }).status).toBe(0);
  const lines = fs.readFileSync(notes, 'utf8').split('\n').filter(line => line.startsWith('- '));
  expect(lines.map(line => line.replace(/ \([0-9a-f]+\)$/, ''))).toEqual(['- Clips stop within a second', '- Pictures save to Photos']);
});

it('a stage after the plan refuses to run without the plan’s values', () => {
  const { mobile } = sandbox();
  for (const stage of ['--build-only', '--upload-only', '--finalize']) {
    const result = run(mobile, [stage, '--android']);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/UAT_VERSION is not set/);
  }
});
