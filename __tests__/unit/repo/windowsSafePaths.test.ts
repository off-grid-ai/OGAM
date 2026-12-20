/**
 * Every tracked path must check out on Windows too: no : " < > | ? * in a name, no name ending in a
 * space or a dot, no reserved device name, and no two paths that differ only in case. One bad name
 * stops `git pull` on Windows for everyone (issue #873).
 */
import { execFileSync } from 'child_process';

const BAD_CHAR = /[:"<>|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

export function windowsPathProblems(paths: string[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const path of paths) {
    for (const part of path.split('/')) {
      if (BAD_CHAR.test(part)) problems.push(`${path}: a character Windows refuses`);
      else if (/[ .]$/.test(part)) problems.push(`${path}: a name ending in a space or a dot`);
      else if (RESERVED.test(part)) problems.push(`${path}: a name Windows reserves`);
    }
    const lower = path.toLowerCase();
    const other = seen.get(lower);
    if (other && other !== path) problems.push(`${path}: differs from ${other} only in case`);
    seen.set(lower, path);
  }
  return problems;
}

describe('tracked paths check out on Windows', () => {
  it('finds each kind of bad name', () => {
    expect(windowsPathProblems(['docs/Title: x "y.md', 'a/b.', 'a/nul.txt', 'A/x', 'a/X', 'src/ok.ts'])).toHaveLength(4);
  });

  it('the repository has none', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
    expect(tracked.length).toBeGreaterThan(100);
    expect(windowsPathProblems(tracked)).toEqual([]);
  });
});
