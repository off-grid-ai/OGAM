const fs = require('node:fs');
const path = require('node:path');

// Pro's native modules (Video Studio film join) live in the private pro/ submodule. Autolink them
// only when pro/ is checked out, so the open-source build compiles and runs without them.
const filmRoot = path.resolve(__dirname, 'pro/native/film');
const proExists = fs.existsSync(path.resolve(__dirname, 'pro/package.json'));

// OGAI-E's SDK and the engines it brings, linked from its checkout (scripts/link-ogai-e.js). None is in this app's
// package.json, so they are named here.
const { engines } = require('./scripts/lib/ogai-engines');
const ogai = Object.fromEntries(
  ['@ogai/react-native', ...engines]
    .map(name => [name, path.resolve(__dirname, 'node_modules', name)])
    .filter(([, link]) => fs.existsSync(link))
    .map(([name, link]) => [name, { root: fs.realpathSync(link) }]),
);

module.exports = {
  dependencies: {
    ...(proExists && fs.existsSync(filmRoot) ? { '@offgrid/film-native': { root: filmRoot } } : {}),
    ...ogai,
  },
};
