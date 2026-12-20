/**
 * No release build declares the dictation bubble (an accessibility service): Play Protect blocks it
 * outside Play, and Mac took it off Play too (2026-12-21). Dev builds keep it; every release build keeps
 * the dictation keyboard.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const gradle = readFileSync(join(__dirname, '../../../android/app/build.gradle'), 'utf8');

describe('release builds leave out the dictation bubble', () => {
  it('a release build reads the bubble manifest only with -PoffgridBubble=true', () => {
    const lines = gradle.split('\n');
    const release = lines.findIndex(line => /^\s*android\.sourceSets\.release\.manifest\.srcFile\("src\/bubble/.test(line));
    expect(release).toBeGreaterThan(0);
    expect(lines[release - 1].trim()).toBe('if (project.findProperty("offgridBubble") == "true") {');
    expect(gradle).not.toMatch(/offgridPlayBuild"\) == "true"\) \{\s*android\.sourceSets\.release\.manifest/);
  });

  it('the main manifest has no accessibility service', () => {
    const main = readFileSync(join(__dirname, '../../../android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(main).not.toMatch(/BIND_ACCESSIBILITY_SERVICE|android\.accessibilityservice/);
  });
});
