import { standardImageModelDefaults } from '@offgrid/models';
import { sdCppCpuMinutesPerImage } from '../../../src/services/sdCppPlacement';

const GB = 1024 * 1024 * 1024;
const minutes = (name: string, packGb: number): number => {
  const { defaultSteps, defaultCfg } = standardImageModelDefaults(name);
  return sdCppCpuMinutesPerImage(packGb * GB, defaultSteps, defaultCfg);
};

describe('minutes for one picture on the CPU', () => {
  it('matches the measured run: RealVisXL Lightning Q4 took 26 minutes', () => {
    expect(minutes('RealVisXL v5.0 Lightning (Light)', 2.67)).toBe(26);
  });

  it('counts a model drawn without guidance as half the work a step', () => {
    expect(sdCppCpuMinutesPerImage(2.67 * GB, 10, 1)).toBe(16);
    expect(minutes('SD-Turbo-GGUF', 1.88)).toBe(8);
  });
});
