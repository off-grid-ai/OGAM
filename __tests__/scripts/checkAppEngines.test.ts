/**
 * A release stops when an engine is missing from the finished app. OGAI-E holds the check, with its tests; every path
 * that ships an app runs it after the build and before anything leaves this machine.
 */
import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '../..');
const CHECK = /check-app-engines\.sh|check_app_engines\(/g;

it.each([
  { file: 'scripts/uat.sh', ships: 'android upload_beta' },
  { file: 'scripts/release.sh', ships: 'gh release create' },
  { file: '.github/workflows/release.yml', ships: 'gh release create' },
  { file: '.github/workflows/release-ios.yml', ships: 'gh release upload' },
  { file: 'fastlane/Fastfile', ships: 'upload_to_play_store(\n      track: "internal"' },
  { file: 'fastlane/Fastfile', ships: 'upload_to_play_store(\n      track: "production"' },
  { file: 'fastlane/Fastfile', ships: 'upload_to_testflight(**options' },
  { file: 'fastlane/Fastfile', ships: 'upload_to_app_store(\n      **auth,\n      ipa:' },
])('$file checks the app before $ships', ({ file, ships }) => {
  const text = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(line => !/^\s*(#|def )/.test(line)).join('\n');
  const at = text.indexOf(ships);
  expect(at).toBeGreaterThan(-1);
  // Inside the same lane, for fastlane: nothing between the lane's start and the upload skips it.
  const lane = Math.max(0, text.lastIndexOf('lane :', at));
  expect(text.slice(lane, at).match(CHECK)).not.toBeNull();
});

// The uploads run without the app's packages, so each fetches OGAI-E's check itself, at the commit the app was built from.
it.each(['upload-android', 'upload-ios'])('the beta\'s %s job has the check it runs', job => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/uat-dev.yml'), 'utf8');
  const [, steps] = workflow.split(`\n  ${job}:\n`);
  const setup = steps.split(/\n {2}\S/)[0].split('setup-mobile\n')[1].split('\n      - ')[0];
  expect(setup).toContain('engine-check-ref: ${{ needs.plan.outputs.ogai_sha }}');
});
