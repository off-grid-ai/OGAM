/**
 * Compiles the app before the first test starts (CI only, see jest.config.js).
 *
 * With an empty or old transform cache, the first suite of a run compiled the whole app (about 2,100 files, 50 s
 * and more) inside its own test's time limit, and failed whatever it checked. Here Jest's own compiler does that
 * work first and leaves it in Jest's cache. A file that does not compile is left for the test that loads it, which
 * then fails with the reason.
 */
const fs = require('node:fs');
const path = require('node:path');
const Runtime = require('jest-runtime').default;
const { createScriptTransformer } = require('@jest/transform');

/** What every suite that opens the app loads, directly or through these. */
const ENTRIES = ['jest.setup.ts', 'App.tsx', '__tests__/harness'];
const COMPILED = /\.[jt]sx?$/;
/** After compiling, every import is a require, the ones React Native makes late included. */
const IMPORTS = /\brequire(?:Actual|Mock)?\(\s*["']([^"']+)["']/g;
/** The package entry points React Native's test environment asks for. */
const RESOLVE = { conditions: ['require', 'default', 'react-native'] };

const entryFiles = (rootDir) => ENTRIES.flatMap(entry => {
  const full = path.join(rootDir, entry);
  if (!fs.statSync(full).isDirectory()) return [full];
  return fs.readdirSync(full).map(name => path.join(full, name));
}).filter(file => COMPILED.test(file));

/** The files one compiled file loads: a stand-in from the Jest config where it names one, and the real file. */
function importsOf(file, code, resolver) {
  return [...code.matchAll(IMPORTS)].flatMap(([, name]) => {
    if (resolver.isCoreModule(name)) return [];
    const found = [resolver.getMockModule(file, name)];
    try {
      found.push(resolver.resolveModule(file, name, RESOLVE));
    } catch {
      // An optional package that is not installed.
    }
    return found.filter(dependency => dependency && COMPILED.test(dependency));
  });
}

module.exports = async function compileBeforeTests(globalConfig, projectConfig) {
  const started = Date.now();
  const { resolver } = await Runtime.createContext(projectConfig, { console, maxWorkers: 1, watch: false, watchman: false });
  const transformer = await createScriptTransformer(projectConfig);
  // As jest-runtime asks for a file it is about to run: the cache is keyed by these too.
  const { changedFiles, collectCoverage, collectCoverageFrom, coverageProvider } = globalConfig;
  const options = {
    isInternalModule: false, supportsDynamicImport: false, supportsExportNamespaceFrom: false,
    supportsStaticESM: false, supportsTopLevelAwait: false,
    changedFiles, collectCoverage, collectCoverageFrom, coverageProvider,
  };

  const seen = new Set(entryFiles(projectConfig.rootDir));
  let failed = 0;
  // A Set hands out what is added while it is walked.
  for (const file of seen) {
    try {
      const { code } = transformer.transform(file, options);
      importsOf(file, code, resolver).forEach(dependency => seen.add(dependency));
    } catch {
      failed += 1;
    }
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`Compiled ${seen.size - failed} files before the tests in ${seconds} s, ${failed} did not compile`);
};
