#!/usr/bin/env node
/**
 * Release check: the Android engine packs people can download fit the engine inside this release.
 *
 *   node scripts/check-engine-packs.mjs [git ref, default HEAD]
 *
 * Reads the live manifest.json and its signature and checks them with the app's own verifier and pinned key
 * (src/services/enginePacks/manifest.ts at that ref), then compares every pack with the React Native, the
 * llama.rn bridge and the llama.cpp build of the release. The app ignores a pack that does not fit, so a
 * mismatch harms nobody; it means the release would get no engine updates.
 *
 * Run by promote.sh, release.sh and release.yml, never on a push: a branch with a newer engine cannot pass
 * until its packs are published. Needs git, Node and npm only (promote.yml installs no node_modules).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** What is wrong with the published packs for this release; empty when they fit. */
export function packProblems(packs, release) {
  const problems = packs.some(pack => pack.abi === 'arm64-v8a') ? [] : ['no arm64-v8a pack is published'];
  for (const pack of packs) {
    const name = `${pack.engineVersion} (${pack.abi})`;
    if (pack.reactNative !== release.reactNative) problems.push(`${name} is built for React Native ${pack.reactNative}; this release has ${release.reactNative}`);
    if (pack.bridge !== release.bridge) problems.push(`${name} is built for another llama.rn bridge than ${release.engineVersion}`);
    if (pack.llamaBuild < release.llamaBuild) problems.push(`${name} carries llama.cpp b${pack.llamaBuild}, older than this release's b${release.llamaBuild}`);
  }
  return problems;
}

async function check(ref) {
  const at = file => execFileSync('git', ['show', `${ref}:${file}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const locked = JSON.parse(at('package-lock.json')).packages;
  const version = name => locked[`node_modules/${name}`].version;
  const engineVersion = version('llama.rn');
  const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8' });
  const engine = JSON.parse(npm('view', `${locked['node_modules/llama.rn'].name}@${engineVersion}`, 'offgrid', '--json'));
  const release = {
    engineVersion,
    reactNative: version('react-native'),
    bridge: engine.engineBridge,
    llamaBuild: Number(engine.llamaCpp.replace(/^b/, '')),
  };

  // The app's own verifier, beside the two packages it imports.
  const dir = mkdtempSync(path.join(tmpdir(), 'engine-packs-'));
  try {
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(path.join(dir, 'manifest.ts'), at('src/services/enginePacks/manifest.ts'));
    npm('install', '--silent', '--no-audit', '--no-fund', '--no-save', '--prefix', dir,
      ...['tweetnacl', 'tweetnacl-util'].map(name => `${name}@${version(name)}`));
    const { ENGINE_PACK_SOURCE, verifyManifest } = await import(pathToFileURL(path.join(dir, 'manifest.ts')).href);
    const get = async url => {
      const answer = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
      return answer.text();
    };
    const [body, signature] = await Promise.all([get(ENGINE_PACK_SOURCE.manifestUrl), get(`${ENGINE_PACK_SOURCE.manifestUrl}.sig`)]);
    return { release, problems: packProblems(verifyManifest(body, signature, ENGINE_PACK_SOURCE.publicKey), release) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { release, problems } = await check(process.argv[2] ?? 'HEAD');
    if (problems.length) {
      console.error(`Engine packs: the published ones do not fit llama.rn ${release.engineVersion}:\n${problems.map(line => `  - ${line}`).join('\n')}\nPublish the packs for this engine first.`);
      process.exit(1);
    }
    console.log(`Engine packs: the published ones fit llama.rn ${release.engineVersion}.`);
  } catch (error) {
    console.error(`Engine packs: could not check them: ${error.message}`);
    process.exit(1);
  }
}
