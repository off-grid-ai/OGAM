/**
 * Which video models this phone makes videos with itself, and when it needs a computer.
 *
 * SPEC (OGAM): one rule, from the phone's memory, decides whether video is made "on this phone" or the
 * app offers "Find my computer". A pack is offered when the phone has the memory the pack asks for; the
 * Light builds and Wan 2.2 Turbo are offered from 11 GB, below that minimum. A phone with none is sent to a
 * computer. A pack is never offered on an OS its weights do not run on, nor one that cannot be
 * downloaded whole (every file sized).
 *
 * A pure rule over the shipped catalog: nothing to fake.
 */
import { CATALOG, isVideoWeightAvailableOn, type ModelEntry } from '@offgrid/models';
import { completeVideoPacks, slowVideoNote, videoPacksForPhone } from '../../../../src/services/phoneVideoPacks';

const ids = (packs: ModelEntry[]) => packs.map(pack => pack.id);
const primary = (pack: ModelEntry) => pack.files.find(file => file.role === 'primary')?.name ?? '';
const LIGHT = ['off-grid-ai/Wan2.1-T2V-1.3B-GGUF-Q4', 'off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4', 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF'];

describe.each(['ios', 'android'])('on %s', os => {
  it('a phone with 8 GB has no pack of its own: video goes to a computer', () => {
    expect(videoPacksForPhone(8, os)).toEqual([]);
  });

  it('a 10 GB phone has none either: 11 GB is the Light builds\' floor', () => {
    expect(videoPacksForPhone(10, os)).toEqual([]);
  });

  it('a 12 GB phone is offered only the Light and Turbo builds', () => {
    const offered = ids(videoPacksForPhone(12, os));
    expect(offered.length).toBeGreaterThan(0);
    for (const id of offered) expect(LIGHT).toContain(id);
  });

  it('every pack offered fits the phone\'s memory (or is a Light build from 11 GB), and more memory never offers fewer', () => {
    let previous: string[] = [];
    for (const ram of [8, 11, 12, 16, 24, 32, 64]) {
      const offered = videoPacksForPhone(ram, os);
      for (const pack of offered) expect(pack.minRamGb! <= ram || (ram >= 11 && LIGHT.includes(pack.id))).toBe(true);
      for (const id of previous) expect(ids(offered)).toContain(id);
      previous = ids(offered);
    }
    // A 16 GB phone gets Wan 2.1 at its own minimum.
    expect(ids(videoPacksForPhone(16, os))).toContain('off-grid-ai/Wan2.1-T2V-1.3B-GGUF');
  });

  it('never offers a pack whose weights this OS cannot run, or one with an unsized file', () => {
    for (const pack of completeVideoPacks(os)) {
      expect(isVideoWeightAvailableOn(primary(pack), os)).toBe(true);
      expect(pack.files.every(file => !!file.sizeBytes)).toBe(true);
    }
    const offeredToBiggestPhone = ids(videoPacksForPhone(128, os));
    for (const pack of CATALOG.filter(entry => entry.kind === 'video' && !isVideoWeightAvailableOn(primary(entry), os)))
      expect(offeredToBiggestPhone).not.toContain(pack.id);
  });
});

describe('a phone chip that was timed drawing clips', () => {
  const TURBO = 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF';
  const WAN21 = 'off-grid-ai/Wan2.1-T2V-1.3B-GGUF-Q4';
  it.each(['SM6475', 'SM8550', 'SM8635', 'SM8650-AB', 'Tensor G3', 'Tensor G4', 'MT6891Z/CZA', 's5e8845'])('%s is offered Turbo alone, at any memory, and is told why the others are slow', chip => {
    for (const ram of [11, 16, 24]) expect(ids(videoPacksForPhone(ram, 'android', chip))).toEqual([TURBO]);
    expect(videoPacksForPhone(8, 'android', chip)).toEqual([]);
    expect(slowVideoNote(WAN21, 'android', chip)).toBe('Too slow for this phone: a clip takes an hour or more, or does not finish. Wan 2.2 Turbo takes 10 to 35 minutes.');
    expect(slowVideoNote(TURBO, 'android', chip)).toBeUndefined();
  });
  it('SM8750 is offered both', () => {
    const offered = ids(videoPacksForPhone(11, 'android', 'SM8750-AB'));
    expect(offered).toContain(TURBO);
    expect(offered).toContain(WAN21);
    expect(slowVideoNote(WAN21, 'android', 'SM8750-AB')).toBeUndefined();
  });
  it('a chip that was not timed keeps what its memory allows, with no claim about its speed', () => {
    expect(ids(videoPacksForPhone(11, 'android', 'SM8475'))).toEqual(ids(videoPacksForPhone(11, 'android', '')));
    expect(slowVideoNote(WAN21, 'android', 'SM8475')).toBeUndefined();
    expect(slowVideoNote(WAN21, 'ios', '')).toBeUndefined();
  });
});

it('Wan 2.2 Turbo is offered from 11 GB on iPhones, not on an 11 GB Android phone; the 20-step Wan 2.2 builds on Android only', () => {
  expect(ids(videoPacksForPhone(11, 'ios'))).toContain('hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF');
  expect(ids(videoPacksForPhone(11, 'android'))).not.toContain('hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF');
  expect(ids(videoPacksForPhone(24, 'android'))).toContain('off-grid-ai/Wan2.2-TI2V-5B-GGUF');
  expect(ids(videoPacksForPhone(128, 'ios')).filter(id => id.startsWith('off-grid-ai/Wan2.2'))).toEqual([]);
});

describe('the default video model, of those installed', () => {
  const { bestInstalledVideoModel } = require('../../../../src/services/phoneVideoPacks');
  const pack = (id: string) => CATALOG.find(model => model.id === id)!;
  it('is Turbo, then one that starts from a picture, then the first', () => {
    const [light21, light22, turbo] = LIGHT.map(pack);
    expect(bestInstalledVideoModel([light21, light22, turbo]).id).toBe(turbo.id);
    expect(bestInstalledVideoModel([light21, light22]).id).toBe(light22.id);
    expect(bestInstalledVideoModel([light21]).id).toBe(light21.id);
    expect(bestInstalledVideoModel([])).toBeUndefined();
  });
});

describe('how long a Turbo clip takes on this phone', () => {
  const { turboClipMinutes } = require('../../../../src/services/phoneVideoPacks');
  const TURBO_WEIGHT = 'Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf';
  const recommended = { width: 960, height: 544, frames: 17, steps: 4 };

  it('is the time measured on that chip at the recommended settings', () => {
    expect(turboClipMinutes(TURBO_WEIGHT, recommended, 'SM8635', 'android')).toBe(10);
    expect(turboClipMinutes(TURBO_WEIGHT, recommended, 'SM8750-AC', 'android')).toBe(6);
  });

  // Each of the 4 steps took about 24 minutes on the Nord 5 at 121 frames.
  it('says close to two hours for 121 frames on the Nord 5', () => {
    const minutes = turboClipMinutes(TURBO_WEIGHT, { ...recommended, frames: 121 }, 'SM8635', 'android');
    expect(minutes).toBeGreaterThan(96);
    expect(minutes).toBeLessThan(125);
  });

  it('says nothing for a chip, model or system that was not timed', () => {
    expect(turboClipMinutes(TURBO_WEIGHT, recommended, 'SM7125', 'android')).toBeUndefined();
    expect(turboClipMinutes('Wan2.1-T2V-1.3B-calibrated-Q4_K_S.gguf', recommended, 'SM8635', 'android')).toBeUndefined();
    expect(turboClipMinutes(TURBO_WEIGHT, recommended, 'A19 Pro', 'ios')).toBeUndefined();
  });
});
