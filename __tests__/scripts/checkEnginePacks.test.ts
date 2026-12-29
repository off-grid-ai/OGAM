/**
 * The release check for the published Android engine packs (scripts/check-engine-packs.mjs).
 *
 * SPEC: a release goes out only when an arm64 pack is published and every pack was built for the release's
 * React Native, llama.rn bridge and llama.cpp build (or a newer one). Every release path that ships Android runs
 * it; no push does. The script itself runs in Node, on packs the test makes.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '../..');
const SCRIPT = path.join(root, 'scripts/check-engine-packs.mjs');
const release = { engineVersion: '0.13.0-b13705.8', reactNative: '0.83.1', bridge: 'new', llamaBuild: 13705 };
const pack = { engineVersion: '0.13.0-b13705.8', abi: 'arm64-v8a', reactNative: '0.83.1', bridge: 'new', llamaBuild: 13705 };

const problems = (packs: object[]): string[] =>
  JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { packProblems } from ${JSON.stringify(SCRIPT)}; console.log(JSON.stringify(packProblems(${JSON.stringify(packs)}, ${JSON.stringify(release)})));`,
  ], { encoding: 'utf8' }));

it('passes packs built for this release, and a newer llama.cpp', () => {
  expect(problems([pack, { ...pack, abi: 'x86_64' }])).toEqual([]);
  expect(problems([{ ...pack, llamaBuild: 13800 }])).toEqual([]);
});

it.each([
  { what: 'no arm64 pack', packs: [{ ...pack, abi: 'x86_64' }], says: 'no arm64-v8a pack' },
  { what: 'another React Native', packs: [{ ...pack, reactNative: '0.82.0' }], says: 'React Native 0.82.0' },
  { what: 'another bridge', packs: [{ ...pack, bridge: 'old' }], says: 'another llama.rn bridge' },
  { what: 'an older llama.cpp', packs: [{ ...pack, llamaBuild: 12032 }], says: 'b12032' },
])('stops a release with $what', ({ packs, says }) => {
  expect(problems(packs)).toEqual([expect.stringContaining(says)]);
});

it.each([
  { file: 'scripts/promote.sh', before: 'git push' },
  { file: 'scripts/release.sh', before: 'npm version patch' },
  { file: '.github/workflows/release.yml', before: 'npm version patch' },
])('$file runs it before it changes anything', ({ file, before }) => {
  const text = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
  const check = text.indexOf('node scripts/check-engine-packs.mjs');
  expect(check).toBeGreaterThan(-1);
  expect(check).toBeLessThan(text.indexOf(before));
});
