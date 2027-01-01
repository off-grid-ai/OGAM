/**
 * Unit tests for the single device + platform aware memory budget owner.
 * The headline regression: a 12GB iPhone must NOT be capped like a 6GB one, so a
 * ~7GB model fits (the gemma-4-E4B case that wrongly failed under a flat 60%).
 */
import { memoryReserveMB, modelLimitMB, modelShare, type LoadingMode } from '@ogai/react-native';
import { fileExceedsBudget, textModelBudget } from '../../../src/services/memoryBudget';

const GB = 1024;
type Os = 'ios' | 'android';
const share = (gb: number, os: Os, mode?: LoadingMode) => modelShare(gb, mode, os);
const limit = (mb: number, os: Os, mode?: LoadingMode) => modelLimitMB(mb, mode, os);
const RESERVE = memoryReserveMB('balanced');
const AGGRESSIVE_RESERVE = memoryReserveMB('aggressive');

describe('the share of the phone models may take', () => {
  it('keeps low-RAM devices conservative (≈2GB on 4GB)', () => {
    expect(share(4, 'ios')).toBe(0.50);
    expect(share(4, 'android')).toBe(0.50);
  });

  it('keeps 6-8GB devices at the prior 0.60 (unchanged)', () => {
    expect(share(6, 'ios')).toBe(0.60);
    expect(share(8, 'android')).toBe(0.60);
  });

  it('raises the fraction for high-RAM devices, higher on iOS (entitlement)', () => {
    expect(share(12, 'ios')).toBeGreaterThan(0.60);
    expect(share(12, 'ios')).toBeGreaterThan(share(12, 'android'));
  });
});

describe('the most a phone gives its models', () => {
  it('lets a ~7GB model fit on a 12GB iPhone (the E4B regression)', () => {
    const budget = limit(12 * GB, 'ios');
    expect(budget).toBeGreaterThan(7 * GB); // 7GB model now fits
  });

  it('caps the 4GB budget at ~2GB (0.50; jetsam-safe, dynamic guard tightens further)', () => {
    // 0.50 * 4096 = 2048; reserve cap (4096-1500=2596) is looser, so fraction binds.
    expect(limit(4 * GB, 'ios')).toBeCloseTo(0.50 * 4 * GB, 0);
  });

  it('never commits past the reserve floor', () => {
    const total = 12 * GB;
    expect(limit(total, 'ios')).toBeLessThanOrEqual(total - RESERVE);
  });
});

describe('load policy — aggressive vs balanced', () => {
  it("defaults to balanced (behaviour-neutral) when policy omitted", () => {
    for (const gb of [4, 8, 12, 24]) {
      expect(share(gb, 'android')).toBe(share(gb, 'android', 'balanced'));
      expect(limit(gb * GB, 'android')).toBe(limit(gb * GB, 'android', 'balanced'));
    }
  });

  it('aggressive commits a strictly larger fraction at every tier', () => {
    for (const [gb, plat] of [[4, 'android'], [8, 'android'], [12, 'android'], [12, 'ios'], [24, 'android']] as const) {
      expect(share(gb, plat, 'aggressive')).toBeGreaterThan(share(gb, plat, 'balanced'));
    }
  });

  it('aggressive holds a smaller (but non-zero) OS reserve — the lenient safeguard', () => {
    expect(memoryReserveMB()).toBe(RESERVE);
    expect(AGGRESSIVE_RESERVE).toBeGreaterThan(0);
    expect(AGGRESSIVE_RESERVE).toBeLessThan(RESERVE);
  });

  it('fails-before/passes-after: a 21GB model is rejected on a 24GB phone under balanced but fits under aggressive', () => {
    const total = 24 * GB;
    const model = 21 * GB;
    // Balanced: 24GB * 0.70 = 16.8GB budget → 21GB does NOT fit.
    expect(limit(total, 'android', 'balanced')).toBeLessThan(model);
    // Aggressive: pushes near the physical ceiling → 21GB fits (Nico's Qwen3 MoE case).
    expect(limit(total, 'android', 'aggressive')).toBeGreaterThanOrEqual(model);
  });

  it('aggressive still never commits past its own reserve floor', () => {
    const total = 24 * GB;
    expect(limit(total, 'android', 'aggressive')).toBeLessThanOrEqual(total - AGGRESSIVE_RESERVE);
  });
});

describe('fit budgets: an iPhone maps GGUF chat weights, nothing else', () => {
  // A 12 GB iPhone reports ~11.2 GB. Gemma 4 12B Q4 is 7.3 GB: under the iPhone's 70% chat
  // ceiling (7.8 GB), past the 62% everything else keeps (6.9 GB).
  const RAM = 11.2;
  const BYTES = 7.3e9;

  it('fits a 7.3 GB chat model on a 12 GB iPhone with the text budget', () => {
    expect(fileExceedsBudget(BYTES, RAM, textModelBudget())).toBe(false);
  });

  it('keeps the strict budget for any other model of that size (image, speech, LiteRT)', () => {
    expect(fileExceedsBudget(BYTES, RAM)).toBe(true);
  });
});
