/**
 * The one list of local stable-diffusion.cpp patches (scripts/video/patches.txt).
 *
 * SPEC: every patch file in scripts/video is listed once, with a tree it applies to and the
 * platforms that apply it; the Android build, the iOS build (and its build key) and the engine
 * bot's --patches-only check read the list through scripts/video/apply-patches.sh, and none of
 * them names a patch of its own. A patch left off the list is neither built nor checked before a bump.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ROOT = path.join(__dirname, '../../..');
const VIDEO = path.join(ROOT, 'scripts/video');
const entries = fs
  .readFileSync(path.join(VIDEO, 'patches.txt'), 'utf8')
  .split('\n')
  .map(line => line.trim())
  .filter(line => line && !line.startsWith('#'))
  .map(line => {
    const [target, patch, platforms, ...rest] = line.split(/\s+/);
    return { target, patch, platforms: platforms?.split(',') ?? [], rest };
  });
const list = (platform: string) =>
  execFileSync('bash', [path.join(VIDEO, 'apply-patches.sh'), '--list', platform], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map(file => path.basename(file));

it('lists every patch in scripts/video once', () => {
  const onDisk = fs.readdirSync(VIDEO).filter(file => file.endsWith('.patch')).sort();
  expect(entries.map(e => e.patch).sort()).toEqual(onDisk);
});

it('gives each patch a tree and only known platforms', () => {
  for (const entry of entries) {
    expect(['.', 'ggml']).toContain(entry.target);
    expect(entry.platforms.length).toBeGreaterThan(0);
    for (const platform of entry.platforms) expect(['android', 'ios']).toContain(platform);
    expect(entry.rest).toEqual([]);
  }
});

it.each(['android', 'ios'])('lists the %s patches in the file order', platform => {
  expect(list(platform)).toEqual(entries.filter(e => e.platforms.includes(platform)).map(e => e.patch));
});

it.each(['scripts/prepare-video-runtime.sh', 'scripts/build-video-ios.sh'])('leaves %s no patch list of its own', script => {
  const source = fs.readFileSync(path.join(ROOT, script), 'utf8');
  expect(source).toContain('scripts/video/apply-patches.sh');
  expect(source.match(/scripts\/video\/[\w-]+\.patch/g) ?? []).toEqual([]);
});

// CI prepares the source, then Gradle runs the same step again: the second run must change nothing, even when a
// later patch rewrote the lines an earlier one added, or the other platform's build used the checkout in between.
it('applies the patches again over a patched checkout, whichever platform patched it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-patches-'));
  try {
    const source = path.join(dir, 'source');
    const file = path.join(source, 'a.cpp');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
    const patch = (name: string, text: string) => {
      fs.writeFileSync(file, text);
      fs.writeFileSync(path.join(dir, name), git('diff'));
      git('commit', '-qam', name);
    };
    fs.mkdirSync(path.join(source, 'ggml'), { recursive: true });
    git('init', '-q');
    execFileSync('git', ['-C', path.join(source, 'ggml'), 'init', '-q']);
    execFileSync('git', ['-C', path.join(source, 'ggml'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'g']);
    fs.writeFileSync(file, 'one\ntwo\nthree\n');
    git('add', 'a.cpp');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD').trim();
    patch('both.patch', 'one\nTWO\nthree\n');
    patch('phone.patch', 'one\nTWO, then more\nthree\n');
    git('reset', '-q', '--hard', base);
    fs.writeFileSync(path.join(dir, 'patches.txt'), '. both.patch android,ios\n. phone.patch android\n');
    fs.copyFileSync(path.join(VIDEO, 'apply-patches.sh'), path.join(dir, 'apply-patches.sh'));
    const apply = (platform: string) =>
      execFileSync('bash', [path.join(dir, 'apply-patches.sh'), platform, source], { stdio: 'pipe' });

    apply('ios');
    expect(fs.readFileSync(file, 'utf8')).toBe('one\nTWO\nthree\n');
    apply('android');
    expect(fs.readFileSync(file, 'utf8')).toBe('one\nTWO, then more\nthree\n');
    const before = fs.statSync(file).mtimeMs;
    apply('android');
    expect(fs.readFileSync(file, 'utf8')).toBe('one\nTWO, then more\nthree\n');
    expect(fs.statSync(file).mtimeMs).toBe(before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('rejects an unknown platform', () => {
  expect(() =>
    execFileSync('bash', [path.join(VIDEO, 'apply-patches.sh'), 'windows', '/tmp'], { stdio: 'pipe' }),
  ).toThrow();
});

// Low GPU priority alone drew a clip 35% slower on an S25 Ultra (28 Dec 2026). With the GPU handed 32 operations
// at a time, which StopCheck does for every clip that is not on the NPU, the loss was gone. OpenCL draws only clips.
it('asks for low GPU priority only while a clip hands its work over in groups', () => {
  const lowPriority = entries.some(e => e.patch === 'android-opencl-low-priority.patch' && e.platforms.includes('android'));
  const common = path.join(ROOT, 'native/video/common');
  const code = (file: string) => fs.readFileSync(path.join(common, file), 'utf8').replace(/\/\/.*$/gm, '');
  const grouped =
    /if \(preferred\.empty\(\)\)\s*sd_set_backend_eval_callback\(\[[\s\S]*?\}, &stopCheck\);/.test(code('VideoRuntime.hpp')) &&
    /operationsBetweenPauses = 32;/.test(code('StopCheck.hpp'));
  expect(lowPriority && !grouped).toBe(false);
});
