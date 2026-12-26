/**
 * The curated Tensor NPU builds: one per Tensor generation from the Pixel 8 to the Pixel 11, each
 * listed only on a phone whose NPU is that chip (Models tab + onboarding share @offgrid/models
 * liteRtFileRunsHere), every portable build on every phone.
 */
import { liteRtFileRunsHere, liteRtNpuSocOf, tensorGenerationOf } from '@offgrid/models';
import { CURATED_LITERT_ENTRIES } from '../../../src/services/curatedLiteRTRegistry';

const tensorEntries = CURATED_LITERT_ENTRIES.filter(e => liteRtNpuSocOf(e.fileName) !== null);
const portableEntries = CURATED_LITERT_ENTRIES.filter(e => liteRtNpuSocOf(e.fileName) === null);
const pixel = (generation: number, npuUsable = true) => ({ soc: `Tensor G${generation}`, npuUsable });

describe('curated Tensor NPU LiteRT builds', () => {
  it('curates a build for every Tensor generation from the Pixel 8 to the Pixel 11 (fixture ground-truth)', () => {
    const generations = new Set(tensorEntries.map(e => tensorGenerationOf(liteRtNpuSocOf(e.fileName))));
    expect([...generations].sort()).toEqual([3, 4, 5, 6]);
  });

  it('lists each Tensor build only on a phone whose NPU is that generation and passed its checks', () => {
    for (const entry of tensorEntries) {
      const generation = tensorGenerationOf(liteRtNpuSocOf(entry.fileName))!;
      expect(liteRtFileRunsHere(entry.fileName, pixel(generation))).toBe(true);
      expect(liteRtFileRunsHere(entry.fileName, pixel(generation === 3 ? 4 : 3))).toBe(false);
      expect(liteRtFileRunsHere(entry.fileName, pixel(generation, false))).toBe(false);
      expect(liteRtFileRunsHere(entry.fileName, { soc: null, npuUsable: false })).toBe(false);
    }
  });

  it('caps every Tensor build at the 4096-token cache compiled into it', () => {
    for (const entry of tensorEntries) expect(entry.maxContextTokens).toBe(4096);
  });

  it('lists portable builds on every phone', () => {
    expect(portableEntries.length).toBeGreaterThan(0);
    for (const entry of portableEntries) {
      expect(liteRtFileRunsHere(entry.fileName, { soc: null, npuUsable: false })).toBe(true);
      expect(liteRtFileRunsHere(entry.fileName, pixel(5))).toBe(true);
    }
  });
});
