const path = require('node:path');
const fs = require('node:fs');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const proPackagePath = path.resolve(__dirname, 'pro');
const proStubPath = path.resolve(__dirname, 'src/bootstrap/proStub.js');
// pro/ is a git submodule: the directory exists even when not checked out, so test
// for a real file inside it (package.json) to detect a populated submodule.
const proExists = fs.existsSync(path.resolve(proPackagePath, 'package.json'));

// @offgrid/sync lives OUTSIDE the project root (shared monorepo). Metro must watch its dist and
// resolve the package + its subpath adapters. We map the subpaths to concrete built files rather
// than enabling `unstable_enablePackageExports` globally (that flag changes resolution for every
// dep and breaks libraries with malformed exports maps). The package ships prebuilt CJS in dist/.
// Metro indexes files by their real path, so a ../shared that is a symlink (a git worktree beside
// the checkout links to the one shared clone) is resolved first, or no alias below would be found.
const sharedRoot = (() => {
  const linked = path.resolve(__dirname, '../shared');
  return fs.existsSync(linked) ? fs.realpathSync(linked) : linked;
})();
const syncPackagePath = path.resolve(sharedRoot, 'packages/sync');
const automationPackagePath = path.resolve(sharedRoot, 'packages/automation');
const ragPackagePath = path.resolve(sharedRoot, 'packages/rag');
// @offgrid/models: cross-platform model contracts (catalog, reasoning-budget rule) shared
// with desktop. Out-of-root like rag, prebuilt CJS in dist/.
const modelsPackagePath = path.resolve(sharedRoot, 'packages/models');
const uiPackagePath = path.resolve(sharedRoot, 'packages/ui');
// @offgrid/design: the one token source for desktop and mobile (colours, type, spacing, motion).
const designPackagePath = path.resolve(sharedRoot, 'packages/design');
// @offgrid/speech: voice-turn decisions (when a spoken turn begins and ends) shared with desktop.
// Out-of-root like sync, so Metro must watch it and be pointed at its built entry.
const speechPackagePath = path.resolve(sharedRoot, 'packages/speech');
// @offgrid/writing (Scribe engine) and @offgrid/notes (links, history rules): pure TS, prebuilt
// CJS. Writing loads its dictionary lazily from a sibling chunk in dist/, so map the entry file and
// let Metro resolve the chunk beside it.
const writingPackagePath = path.resolve(sharedRoot, 'packages/writing');
const notesPackagePath = path.resolve(sharedRoot, 'packages/notes');
// @offgrid/notes-editor: the Notes Page editor, prebuilt as one HTML page for the WebView.
const notesEditorPackagePath = path.resolve(sharedRoot, 'packages/notes-editor');
// @offgrid/i18n: app languages. Its JSX runtime stands in for React's for this app's own code (see
// resolveRequest), so text children and readable props show in the app language. In English it hands React
// the same props. Library code in node_modules keeps React's runtime.
const i18nPackagePath = path.resolve(sharedRoot, 'packages/i18n');
// @offgrid/features: the one feature list (onboarding groups and parts, tiers, model kinds).
const featuresPackagePath = path.resolve(sharedRoot, 'packages/features');
// @offgrid/failures: why something failed, as one plain line and one next step (every product).
const failuresPackagePath = path.resolve(sharedRoot, 'packages/failures');
// @offgrid/self-setup: the rules and card words for setup changes the assistant makes (both apps).
const selfSetupPackagePath = path.resolve(sharedRoot, 'packages/self-setup');
// @offgrid/workspace: the file tools the assistant gets in a folder you pick, their diff and search rules (both apps).
const workspacePackagePath = path.resolve(sharedRoot, 'packages/workspace');
const i18nJsxRuntimes = {
  'react/jsx-runtime': path.resolve(i18nPackagePath, 'dist/jsx-runtime.cjs'),
  'react/jsx-dev-runtime': path.resolve(i18nPackagePath, 'dist/jsx-dev-runtime.cjs'),
};
// In front of it, the app's own runtime (src/i18n/jsxRuntime.js): "this device" instead of "this phone"
// on a wide window. Its own `react/jsx-runtime` is the i18n one above.
const appJsxRuntimes = {
  'react/jsx-runtime': path.resolve(__dirname, 'src/i18n/jsxRuntime.js'),
  'react/jsx-dev-runtime': path.resolve(__dirname, 'src/i18n/jsxDevRuntime.js'),
};
const appRuntimeFiles = new Set(Object.values(appJsxRuntimes));
const usesI18nRuntime = (origin) =>
  !origin.startsWith(i18nPackagePath + path.sep) && !origin.includes(`${path.sep}node_modules${path.sep}`);
// Real path too: a shared worktree's node_modules may link to the main checkout's, and Metro indexes real paths.
const sharedNodeModulesPath = (() => {
  const own = path.resolve(sharedRoot, 'node_modules');
  return fs.existsSync(own) ? fs.realpathSync(own) : own;
})();
// A git worktree links each package to the main checkout (scripts/link-worktree-deps.sh). Metro
// indexes files by their real path, so it must also watch the folder those links point into.
const linkedNodeModulesPaths = (() => {
  const own = path.resolve(__dirname, 'node_modules');
  // No react-native yet (a fresh checkout before npm ci): nothing linked to watch.
  if (!fs.existsSync(path.resolve(own, 'react-native'))) return [];
  const real = path.dirname(fs.realpathSync(path.resolve(own, 'react-native')));
  return real === own ? [] : [real];
})();
// @ogai/react-native: OGAI-E, the one door to every AI model. Linked from its checkout (scripts/link-ogai-e.js), so Metro
// watches the real folders and takes its source; its GGUF engine comes with it.
const ogaiPackagePath = (name) => {
  const linked = path.resolve(__dirname, 'node_modules/@ogai', name);
  return fs.existsSync(linked) ? fs.realpathSync(linked) : linked;
};
const ogaiSdkPath = ogaiPackagePath('react-native');
const ogaiRouterPath = ogaiPackagePath('router');
const ogaiLlamaPath = ogaiPackagePath('llama.rn');
const syncRuntimeModules = {
  '@ogai/react-native': path.resolve(ogaiSdkPath, 'src/index.ts'),
  '@ogai/router': path.resolve(ogaiRouterPath, 'src/index.ts'),
  '@noble/hashes/hkdf': path.resolve(sharedNodeModulesPath, '@noble/hashes/hkdf.js'),
  '@noble/hashes/hmac': path.resolve(sharedNodeModulesPath, '@noble/hashes/hmac.js'),
  '@noble/hashes/sha256': path.resolve(sharedNodeModulesPath, '@noble/hashes/sha256.js'),
  '@noble/hashes/legacy': path.resolve(sharedNodeModulesPath, '@noble/hashes/legacy.js'),
  '@noble/hashes/scrypt': path.resolve(sharedNodeModulesPath, '@noble/hashes/scrypt.js'),
  '@noble/hashes/sha2': path.resolve(sharedNodeModulesPath, '@noble/hashes/sha2.js'),
  '@noble/hashes/utils': path.resolve(sharedNodeModulesPath, '@noble/hashes/utils.js'),
  // Writing's ESM build (what package exports pick through node_modules/@offgrid/writing) loads its
  // dictionary with import(), a lazy bundle in dev that the phone requests at a `../shared/…` URL
  // Metro cannot serve: spelling went silent. The CJS build requires the chunk, so it is bundled.
  '@offgrid/writing': path.resolve(writingPackagePath, 'dist/index.cjs'),
};

const config = {
  // pro/ is a submodule inside the project root, so Metro already watches it by default. The sync
  // package is out-of-root, so Metro must be told to watch it (for its dist) — nothing else needed.
  watchFolders: [
    syncPackagePath,
    automationPackagePath,
    ragPackagePath,
    modelsPackagePath,
    speechPackagePath,
    writingPackagePath,
    notesPackagePath,
    notesEditorPackagePath,
    uiPackagePath,
    designPackagePath,
    i18nPackagePath,
    featuresPackagePath,
    failuresPackagePath,
    selfSetupPackagePath,
    workspacePackagePath,
    sharedNodeModulesPath,
    ...[ogaiSdkPath, ogaiRouterPath, ogaiLlamaPath].filter((dir) => fs.existsSync(dir)),
    ...linkedNodeModulesPaths,
  ],
  resolver: {
    // When resolving modules from outside the project root (i.e. @offgrid/pro),
    // Metro falls back here so @babel/runtime and all other peer deps are found.
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules'), sharedNodeModulesPath],
    resolveRequest: (context, moduleName, platform) => {
      const syncRuntimeModule = syncRuntimeModules[moduleName];
      if (syncRuntimeModule) {
        return { type: 'sourceFile', filePath: syncRuntimeModule };
      }
      // 'llama.rn' is the name the speech engines still ask for.
      if (moduleName === '@ogai/llama.rn' || moduleName === 'llama.rn') return context.resolveRequest(context, ogaiLlamaPath, platform);
      const i18nRuntime = i18nJsxRuntimes[moduleName];
      if (i18nRuntime && usesI18nRuntime(context.originModulePath)) {
        const origin = context.originModulePath;
        // The app's runtime wraps the i18n one; everything else of the app's goes through the app's.
        const filePath = appRuntimeFiles.has(origin) ? i18nRuntime : appJsxRuntimes[moduleName];
        return { type: 'sourceFile', filePath };
      }
      // The translated catalogs (src/i18n/appLanguage.ts): '@offgrid/i18n' itself maps to one file below.
      if (moduleName.startsWith('@offgrid/i18n/catalogs/')) {
        return { type: 'sourceFile', filePath: path.resolve(i18nPackagePath, moduleName.slice('@offgrid/i18n/'.length)) };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
    extraNodeModules: {
      // Exposes src/ as @offgrid/core so @offgrid/pro can import the design system,
      // stores, and registries without a circular package dependency.
      '@offgrid/core': path.resolve(__dirname, 'src'),
      // Shared, pure-TS RAG decisions. Point Metro at the built CommonJS entry directly:
      // resolving the external package directory can fail in an already-running dev server
      // after the file dependency is added, even though Node can resolve the package.
      '@offgrid/rag': path.resolve(ragPackagePath, 'dist/index.js'),
      // Documents attached to chat (ingest, retrieval, prompt shape); its splitter is bundled in.
      '@offgrid/rag/documents': path.resolve(ragPackagePath, 'dist/documents/index.js'),
      '@offgrid/models': path.resolve(modelsPackagePath, 'dist/index.js'),
      '@offgrid/speech': path.resolve(speechPackagePath, 'dist/index.cjs'),
      '@offgrid/ui': path.resolve(uiPackagePath, 'dist/index.js'),
      '@offgrid/writing': path.resolve(writingPackagePath, 'dist/index.cjs'),
      '@offgrid/notes': path.resolve(notesPackagePath, 'dist/index.cjs'),
      '@offgrid/notes-editor/webview-html': path.resolve(notesEditorPackagePath, 'dist/webview-html.js'),
      '@offgrid/design': path.resolve(designPackagePath, 'dist/index.js'),
      '@offgrid/i18n': path.resolve(i18nPackagePath, 'dist/index.cjs'),
      '@offgrid/features': path.resolve(featuresPackagePath, 'dist/index.js'),
      '@offgrid/failures': path.resolve(failuresPackagePath, 'dist/index.js'),
      '@offgrid/self-setup': path.resolve(selfSetupPackagePath, 'dist/index.js'),
      '@offgrid/workspace': path.resolve(workspacePackagePath, 'dist/index.js'),
      // @offgrid/sync owns this dependency in its package manifest. Metro still needs the
      // out-of-root file dependency mapped to a watched, built CommonJS entry.
      '@offgrid/automation': path.resolve(automationPackagePath, 'dist/index.js'),
      // Points to the real pro package when present on disk (store builds),
      // falls back to a null stub so free builds bundle cleanly.
      '@offgrid/pro': proExists ? proPackagePath : proStubPath,
      // Single source of truth for react-native-fs. The app imports
      // 'react-native-fs', but executorch's bare-resource-fetcher pulls the
      // maintained fork '@dr.pogodin/react-native-fs'. Shipping both produces
      // duplicate RNFS Objective-C symbols at link time on iOS, so we alias the
      // old name onto the fork and keep a single native module.
      'react-native-fs': path.resolve(__dirname, 'src/shims/react-native-fs.ts'),
      // @offgrid/sync (out-of-root, prebuilt CJS). Main + subpath adapters mapped explicitly so we
      // don't have to enable global package-exports. Keep in step with the package's exports map.
      '@offgrid/sync': syncPackagePath,
      '@offgrid/sync/rn': path.resolve(syncPackagePath, 'dist/adapters/rn-tcp.js'),
      '@offgrid/sync/rn-discovery': path.resolve(syncPackagePath, 'dist/adapters/rn-discovery.js'),
      '@offgrid/sync/portable': path.resolve(syncPackagePath, 'dist/portable/index.js'),
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
