#!/usr/bin/env node
/**
 * Links OGAI-E's React Native SDK into node_modules from its checkout, until it is on npm in the version this app
 * needs. Run it after npm install. OGAI_E_DIR names the checkout when it is not beside this repo or in the usual place.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const app = path.resolve(__dirname, '..');
const found = [process.env.OGAI_E_DIR, path.resolve(app, '../ogai-e'), path.join(os.homedir(), 'wednesday/off-grid-ai/ogai-e')]
  .filter(Boolean)
  .find(dir => fs.existsSync(path.join(dir, 'packages/react-native/package.json')));
if (!found) {
  console.error('OGAI-E is not on this machine. Clone github.com/off-grid-ai/ogai-e beside this repo, or set OGAI_E_DIR.');
  process.exit(1);
}
// The real folder: Metro does not follow a link that leads through another one.
const checkout = fs.realpathSync(found);

const { engines } = require('./lib/ogai-engines');
const links = {
  '@ogai/react-native': path.join(checkout, 'packages/react-native'),
  '@ogai/router': path.join(checkout, 'packages/router'),
  // The engines the SDK brings.
  ...Object.fromEntries(engines.map(name => [name, path.join(checkout, 'node_modules', name)])),
};
const missing = engines.filter(name => !fs.existsSync(links[name]));
if (missing.length) {
  console.error(`OGAI-E has not installed ${missing.join(', ')}. Run npm ci in ${checkout}, then this again.`);
  process.exit(1);
}
fs.mkdirSync(path.join(app, 'node_modules/@ogai'), { recursive: true });
for (const [name, target] of Object.entries(links)) {
  const link = path.join(app, 'node_modules', name);
  const there = fs.lstatSync(link, { throwIfNoEntry: false });
  // A real folder is an npm install: it wins.
  if (there && !there.isSymbolicLink()) continue;
  if (there) fs.unlinkSync(link);
  fs.symlinkSync(target, link, 'dir');
  console.log(`${name} -> ${target}`);
}
