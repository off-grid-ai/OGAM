/**
 * The published Android engine updates must fit the engine inside a release. OGAI-E holds the check, with its tests; every
 * path that ships Android runs it before it changes anything, and no push does.
 */
import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '../..');

it.each([
  { file: 'scripts/promote.sh', before: 'git push' },
  { file: 'scripts/release.sh', before: 'npm version patch' },
  { file: '.github/workflows/release.yml', before: 'npm version patch' },
])('$file runs it before it changes anything', ({ file, before }) => {
  const text = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
  const check = text.indexOf('/scripts/check-engine-packs.mjs');
  expect(check).toBeGreaterThan(-1);
  expect(check).toBeLessThan(text.indexOf(before));
});
