import fs from 'fs';
import path from 'path';

/**
 * Load a module from the private `pro/` submodule, or skip the suite when it genuinely is not here.
 *
 * The distinction matters more than it looks. An open-core checkout has no `pro/` at all, and those suites have
 * nothing to test - skipping is right. But a `pro/` that IS present and whose module fails to LOAD is a broken
 * test, and a plain try/catch turns it into a passing one: every case early-returns and the suite reports green
 * having asserted nothing. That happened while writing these - five tests "passed" against a module that could
 * not be imported, because a transitive import needed a native module the jest environment does not provide.
 *
 * So: absent submodule, skip. Present submodule that will not load, throw with the real cause attached.
 */
/**
 * Is the private submodule here at all?
 *
 * Synchronous and file-system based on purpose: a suite has to choose between `describe` and `describe.skip` at
 * MODULE level, before jest registers its cases. Deciding in beforeAll is too late - the cases are already
 * registered, each returns early, and jest reports them as PASSED. An open-core checkout then looks like it
 * verified the pro surface having run nothing, which is the same silent-green trap requirePro closes, one level up.
 */
export function proIsPresent(): boolean {
  return fs.existsSync(path.join(path.resolve(__dirname, '../../../pro'), 'package.json'));
}

/** Why a Pro module did not load: null when pro/ is not here (skip the suite), and a loud failure when it is. */
export function onlyWithoutPro(specifier: string, cause: unknown): null {
  if (!proIsPresent()) {
    console.warn(`pro/ is absent - skipping the suite that needs ${specifier}`);
    return null;
  }
  throw new Error(
    `pro/ is present but ${specifier} could not be loaded, so this suite would have passed ` +
      `without asserting anything: ${cause instanceof Error ? cause.message : String(cause)}`,
  );
}

export function requirePro<T>(specifier: string): T | undefined {
  try {
    return require(specifier) as T;
  } catch (cause) {
    return onlyWithoutPro(specifier, cause) ?? undefined;
  }
}
