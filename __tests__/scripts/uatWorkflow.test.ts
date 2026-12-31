/**
 * The parallel mobile nightly (.github/workflows/uat-dev.yml).
 *
 * SPEC: a plan job pins the version; every job builds the run's own commit (github.sha); Android and iOS build in parallel;
 * each upload starts only once every build that runs has succeeded; finalize (commit, tag, GitHub
 * prerelease) starts only once every upload has. The plan reads the private shared repository's
 * origin/main, so its shared checkout keeps credentials.
 *
 * These read the workflow as data, so a broken nightly shows on the pull request, not at night.
 */
import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';

type Step = { uses?: string; with?: Record<string, unknown>; run?: string };
type Job = { needs?: string | string[]; if?: string; steps: Step[] };

const workflow = parse(fs.readFileSync(path.join(__dirname, '../../.github/workflows/uat-dev.yml'), 'utf8')) as {
  jobs: Record<string, Job>;
};
const jobs = workflow.jobs;
const needs = (name: string) => ([] as string[]).concat(jobs[name].needs ?? []);
const checkouts = (job: Job) => job.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
const PINNED = '${{ github.sha }}';
const SETUP_MOBILE = './.github/actions/setup-mobile';
const action = (name: string) =>
  parse(fs.readFileSync(path.join(__dirname, `../../.github/actions/${name}/action.yml`), 'utf8')) as { runs: { steps: Step[] } };
const setupMobile = action('setup-mobile').runs;

it('the plan keeps credentials on the shared checkout it fetches with uat.sh --plan', () => {
  const plan = jobs.plan;
  expect(plan.steps.some(step => step.run?.includes('scripts/uat.sh --plan'))).toBe(true);
  const shared = checkouts(plan).filter(step => step.with?.repository === 'off-grid-ai/shared');
  expect(shared).toHaveLength(1);
  expect(shared[0].with?.['persist-credentials']).not.toBe(false);
});

it('both builds take shared and OGAI-E at the commits the plan recorded, and finalize tags them', () => {
  expect(checkouts(jobs.plan).map(step => step.with?.repository)).toEqual(expect.arrayContaining(['off-grid-ai/shared', 'off-grid-ai/ogai-e']));
  for (const name of ['build-android', 'build-ios']) {
    const setup = jobs[name].steps.find(step => step.uses === SETUP_MOBILE)?.with;
    expect(setup?.['shared-ref']).toBe('${{ needs.plan.outputs.shared_sha }}');
    expect(setup?.['ogai-ref']).toBe('${{ needs.plan.outputs.ogai_sha }}');
  }
  for (const name of Object.keys(jobs).filter(job => job !== 'plan'))
    expect((jobs[name] as { env?: Record<string, string> }).env?.UAT_OGAI_SHA).toBe('${{ needs.plan.outputs.ogai_sha }}');
});

it('every release job builds the OGAI-E commit this one pins', () => {
  const resolve = 'bash scripts/resolve-ogai-e-commit.sh >> "$GITHUB_OUTPUT"';
  const pinned = '${{ steps.ogai_e.outputs.commit }}';
  const stepsOf = (file: string) =>
    Object.values((parse(fs.readFileSync(path.join(__dirname, `../../.github/workflows/${file}.yml`), 'utf8')) as { jobs: Record<string, Job> }).jobs)[0].steps;
  const engine = checkouts(jobs.plan).find(step => step.with?.repository === 'off-grid-ai/ogai-e');
  expect(engine?.with?.ref).toBe(pinned);
  expect(jobs.plan.steps.some(step => step.run === resolve)).toBe(true);
  for (const file of ['release', 'release-ios', 'ota']) {
    const steps = stepsOf(file);
    const setup = steps.findIndex(step => step.uses === SETUP_MOBILE);
    const at = steps.findIndex(step => step.run === resolve);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(setup);
    expect(steps[setup].with?.['ogai-ref']).toBe(file === 'ota' ? '${{ inputs.ogai_ref || steps.ogai_e.outputs.commit }}' : pinned);
  }
});

it('every build, upload and finalize job checks out the run\'s own commit, the one the plan read', () => {
  const later = Object.keys(jobs).filter(name => name !== 'plan');
  expect(later.sort()).toEqual(['build-android', 'build-ios', 'finalize', 'upload-android', 'upload-ios']);
  for (const name of later) {
    expect(needs(name)).toContain('plan');
    const own = checkouts(jobs[name]).filter(step => !step.with?.repository);
    expect(own).toHaveLength(1);
    expect(own[0].with?.ref).toBe(PINNED);
  }
});

it('Android and iOS build in parallel, uploads wait for both builds, finalize waits for both uploads', () => {
  expect(needs('build-android')).toEqual(['plan']);
  expect(needs('build-ios')).toEqual(['plan']);
  for (const upload of ['upload-android', 'upload-ios']) {
    expect(needs(upload)).toEqual(expect.arrayContaining(['build-android', 'build-ios']));
    // A failed build anywhere stops every upload.
    expect(jobs[upload].if).toContain("!contains(needs.*.result, 'failure')");
  }
  expect(needs('finalize')).toEqual(expect.arrayContaining(['upload-android', 'upload-ios']));
  // A release carries the APK, the AAB and the IPA: it is cut only when both uploads succeeded.
  expect(jobs.finalize.if).toContain("needs.upload-android.result == 'success'");
  expect(jobs.finalize.if).toContain("needs.upload-ios.result == 'success'");
  expect(jobs.finalize.steps.some(step => step.run?.includes('scripts/uat.sh --finalize'))).toBe(true);
});

it('each build saves node_modules before it builds, so native build output never enters the cache', () => {
  // The save lives in the shared setup (.github/actions/setup-mobile), right after the install.
  const install = setupMobile.steps.findIndex(step => step.run === 'npm ci');
  const save = setupMobile.steps.findIndex(step => step.uses?.startsWith('actions/cache/save@') && step.with?.path === 'node_modules');
  expect(install).toBeGreaterThan(-1);
  expect(save).toBe(install + 1);
  for (const name of ['build-android', 'build-ios']) {
    const steps = jobs[name].steps;
    const setup = steps.findIndex(step => step.uses === SETUP_MOBILE);
    const build = steps.findIndex(step => step.run?.includes('scripts/uat.sh --build-only'));
    expect(setup).toBeGreaterThan(-1);
    expect(setup).toBeLessThan(build);
  }
});

it('the build caches are pinned by full commit SHA', () => {
  // The builds' own steps and the shared setups they call.
  const caching = [...Object.values(jobs).flatMap(job => job.steps), ...['setup-mobile', 'setup-ios', 'setup-android'].flatMap(name => action(name).runs.steps)]
    .map(step => step.uses)
    .filter((uses): uses is string => /^(actions\/cache|hendrikmuhs\/ccache-action|gradle\/actions)/.test(uses ?? ''));
  expect(caching.length).toBeGreaterThan(0);
  for (const uses of caching) expect(uses).toMatch(/@[0-9a-f]{40}$/);
});

describe('a beta signed now and published later', () => {
  const inputs = (parse(fs.readFileSync(path.join(__dirname, '../../.github/workflows/uat-dev.yml'), 'utf8')) as {
    on: { workflow_dispatch: { inputs: Record<string, { default: unknown }> } };
  }).on.workflow_dispatch.inputs;
  /** Whether GitHub would start the job: its own condition, worked out for these inputs and results. */
  const runs = (name: string, given: Record<string, unknown>, results: Record<string, string>) => {
    const js = (jobs[name].if ?? '')
      .replace(/^\$\{\{|\}\}$/g, '')
      .replace(/!cancelled\(\)/g, 'true')
      .replace(/!contains\(needs\.\*\.result, 'failure'\)/g, "!Object.values(needs).some(job => job.result === 'failure')")
      .replace(/needs\.([a-z-]+)\.result/g, "needs['$1'].result");
    const jobResults = Object.fromEntries(needs(name).map(job => [job, { result: results[job] }]));
    // eslint-disable-next-line no-new-func
    return new Function('inputs', 'needs', `return (${js});`)(given, jobResults) as boolean;
  };
  const uploads = ['upload-android', 'upload-ios'];
  const built = { plan: 'success', 'build-android': 'success', 'build-ios': 'success' };
  const skipped = { plan: 'success', 'build-android': 'skipped', 'build-ios': 'skipped' };

  it('publishes by default, as before', () => {
    expect(inputs.publish.default).toBe(true);
    for (const upload of uploads) expect(runs(upload, { platform: 'both', publish: true, from_run: '' }, built)).toBe(true);
  });

  it('uploads nothing and tags nothing with publish off, even when both builds succeed', () => {
    for (const upload of uploads) expect(runs(upload, { platform: 'both', publish: false, from_run: '' }, built)).toBe(false);
    expect(runs('finalize', {}, { plan: 'success', 'upload-android': 'skipped', 'upload-ios': 'skipped' })).toBe(false);
  });

  it('builds nothing and uploads the earlier run\'s files with from_run', () => {
    const given = { platform: 'both', publish: true, from_run: '123' };
    for (const build of ['build-android', 'build-ios']) expect(runs(build, given, { plan: 'success' })).toBe(false);
    for (const upload of uploads) expect(runs(upload, given, skipped)).toBe(true);
    // The plan is where the earlier run is checked: refused there, nothing is published.
    for (const upload of uploads) expect(runs(upload, given, { ...skipped, plan: 'failure' })).toBe(false);
    for (const name of [...uploads, 'finalize']) {
      const downloads = jobs[name].steps.filter(step => step.uses?.startsWith('actions/download-artifact@'));
      expect(downloads.length).toBeGreaterThan(0);
      for (const step of downloads) expect(step.with?.['run-id']).toBe('${{ env.BUILDS_RUN }}');
    }
  });

  it('never uploads when a build was skipped without from_run', () => {
    for (const upload of uploads) expect(runs(upload, { platform: 'both', publish: true, from_run: '' }, skipped)).toBe(false);
  });
});

it('each upload job really uploads its platform, so a green job means the store has the build', () => {
  for (const platform of ['android', 'ios']) {
    const uploads = jobs[`upload-${platform}`].steps.filter(step => step.run?.includes(`scripts/uat.sh --upload-only --${platform}`));
    expect(uploads).toHaveLength(1);
  }
  const uatScript = fs.readFileSync(path.join(__dirname, '../../scripts/uat.sh'), 'utf8');
  for (const platform of ['android', 'ios']) {
    expect(uatScript).toMatch(new RegExp(`^(?!\\s*#).*bundle exec fastlane ${platform} upload_beta`, 'm'));
  }
});
