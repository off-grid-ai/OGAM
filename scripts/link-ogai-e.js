#!/usr/bin/env node
/**
 * Links OGAI-E's React Native SDK into node_modules from its checkout, until it is on npm in the version this app
 * needs. Run it after npm install. OGAI_E_DIR names the checkout when it is not beside this repo or in the usual place.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const app = path.resolve(__dirname, '..');
const checkout = [process.env.OGAI_E_DIR, path.resolve(app, '../ogai-e'), path.join(os.homedir(), 'wednesday/off-grid-ai/ogai-e')]
  .filter(Boolean)
  .find(dir => fs.existsSync(path.join(dir, 'packages/react-native/package.json')));
if (!checkout) {
  console.error('OGAI-E is not on this machine. Clone github.com/off-grid-ai/ogai-e beside this repo, or set OGAI_E_DIR.');
  process.exit(1);
}

const links = {
  'react-native': path.join(checkout, 'packages/react-native'),
  router: path.join(checkout, 'packages/router'),
  // The engine for GGUF models, which the SDK brings.
  'llama.rn': path.join(checkout, 'node_modules/@ogai/llama.rn'),
};
if (!fs.existsSync(links['llama.rn'])) {
  console.error(`OGAI-E has no engine installed. Run npm ci in ${checkout}, then this again.`);
  process.exit(1);
}
const scope = path.join(app, 'node_modules/@ogai');
fs.mkdirSync(scope, { recursive: true });
for (const [name, target] of Object.entries(links)) {
  const link = path.join(scope, name);
  const there = fs.lstatSync(link, { throwIfNoEntry: false });
  // A real folder is an npm install: it wins.
  if (there && !there.isSymbolicLink()) continue;
  if (there) fs.unlinkSync(link);
  fs.symlinkSync(target, link, 'dir');
  console.log(`@ogai/${name} -> ${target}`);
}
