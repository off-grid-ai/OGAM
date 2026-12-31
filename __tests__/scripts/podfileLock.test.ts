/**
 * scripts/check-podfile-lock.js: CI stops when pod install changed ios/Podfile.lock.
 *
 * Some pod specs hold the checkout's own path, so their checksum differs on every machine; that is not a change.
 * The real script runs in a throwaway repository, with the lock and pod specs `pod install` would leave.
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.join(__dirname, '../../scripts/check-podfile-lock.js');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
let root: string;

const lock = ({ engine = '0.1.1', hermes = 'aaa', llama = 'bbb' }) =>
  `PODS:\n  - hermes-engine (0.14.0)\n  - ogai-react-native (${engine})\n\nSPEC CHECKSUMS:\n  hermes-engine: ${hermes}\n  llama-rn: ${llama}\n\nCOCOAPODS: 1.15.2\n`;
const save = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const check = (installed: string) => {
  save('ios/Podfile.lock', installed);
  return spawnSync('node', [SCRIPT], { cwd: root, encoding: 'utf8', env });
};

beforeEach(() => {
  root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'podfile-lock-'))), 'app');
  save('ios/Podfile.lock', lock({}));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, env });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  save('ios/Pods/Local Podspecs/hermes-engine.podspec.json', JSON.stringify({ cli: `${root}/node_modules/hermesc` }));
  save('ios/Pods/Local Podspecs/llama-rn.podspec.json', '{}');
});
afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

it('passes the lock as committed, and a checksum that holds this machine’s path', () => {
  expect(check(lock({})).status).toBe(0);
  expect(check(lock({ hermes: 'ccc' })).status).toBe(0);
});

it.each([['another pod version', { engine: '0.1.0' }], ['another pod’s contents', { llama: 'ddd' }]])('stops on %s', (_what, change) => {
  const result = check(lock(change));
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('pod install changed ios/Podfile.lock');
});
