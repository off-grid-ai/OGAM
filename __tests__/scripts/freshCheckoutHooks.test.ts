/**
 * A fresh clone or worktree has an empty pro/ until the submodule is fetched. Installing and committing
 * there must leave this repository's hooks on and its action id list whole.
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO = path.resolve(__dirname, '../..');
const LIST = 'src/services/analytics/actionIds.generated.ts';

// A git hook sets GIT_DIR and friends; the throwaway repositories here must not inherit them.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))) as NodeJS.ProcessEnv;

describe('a checkout without the pro submodule', () => {
  let root: string;
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  const run = (command: string, ...args: string[]) => spawnSync(command, args, { cwd: root, env, encoding: 'utf8' });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-checkout-')));
    git('init', '-q');
    for (const script of ['scripts/git-hooks-path.sh', 'scripts/collect-action-ids.js']) {
      write(script, fs.readFileSync(path.join(REPO, script), 'utf8'));
    }
    write('src/Send.tsx', '<Button testID="send-button" />');
    write(LIST, '// the committed list, with "pro-only-button"\n');
    fs.mkdirSync(path.join(root, 'pro'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('install keeps this repository\'s hooks on', () => {
    expect(run('bash', 'scripts/git-hooks-path.sh').status).toBe(0);
    expect(git('config', 'core.hooksPath')).toBe(path.join(root, '.husky/_'));
  });

  it('install gives Pro its own hooks once it is checked out', () => {
    git('init', '-q', 'pro');
    expect(run('bash', 'scripts/git-hooks-path.sh').status).toBe(0);
    expect(git('config', 'core.hooksPath')).toBe(path.join(root, '.husky/_'));
    expect(git('-C', 'pro', 'config', 'core.hooksPath')).toBe('.githooks');
  });

  it('a commit leaves the action id list as it is, and says why', () => {
    const before = read(LIST);
    const result = run('node', 'scripts/collect-action-ids.js');
    expect(result.status).toBe(0);
    expect(read(LIST)).toBe(before);
    expect(result.stderr).toContain('pro/ is not checked out');
  });

  it('with Pro checked out the list is rebuilt from both', () => {
    write('pro/Vault.tsx', '<Button testID="vault-button" />');
    expect(run('node', 'scripts/collect-action-ids.js').status).toBe(0);
    expect(read(LIST)).toContain('"send-button"');
    expect(read(LIST)).toContain('"vault-button"');
    expect(read(LIST)).not.toContain('pro-only-button');
  });
});
