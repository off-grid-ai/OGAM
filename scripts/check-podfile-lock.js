#!/usr/bin/env node
/**
 * Fails when `pod install` changed ios/Podfile.lock: the commit names other pods than the app is built with.
 * Run it after pod install. Some pod specs (hermes-engine, react-native-executorch) hold this checkout's own path, so
 * their checksum differs on every machine: those lines alone may differ.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const app = process.cwd();
const specs = path.join(app, 'ios/Pods/Local Podspecs');
const onThisMachine = fs
  .readdirSync(specs)
  .filter(file => fs.readFileSync(path.join(specs, file), 'utf8').includes(path.dirname(app)))
  .map(file => `  ${file.replace(/\.podspec(\.json)?$/, '')}: `);

const comparable = lock => {
  const [pods, checksums = ''] = lock.split('\nSPEC CHECKSUMS:\n');
  return [pods, ...checksums.split('\n').filter(line => !onThisMachine.some(start => line.startsWith(start)))].join('\n');
};
const committed = execFileSync('git', ['show', 'HEAD:ios/Podfile.lock'], { encoding: 'utf8', maxBuffer: 1 << 26 });
if (comparable(committed) !== comparable(fs.readFileSync('ios/Podfile.lock', 'utf8'))) {
  console.log(execFileSync('git', ['diff', 'HEAD', '--', 'ios/Podfile.lock'], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  console.log('::error::pod install changed ios/Podfile.lock. Run "bundle exec pod install --project-directory=ios" and commit the lock.');
  process.exit(1);
}
console.log('ios/Podfile.lock names the pods this app is built with.');
