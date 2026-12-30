/**
 * Picture loads read the kernel's MemAvailable; every other load keeps the reading it had.
 *
 * The phone's memory is faked at the native module with the numbers Test Lab phones gave on 29 Dec 2026
 * (no chat model in memory). hardwareService and the residency manager run for real.
 */
import { hardwareService } from '../../../src/services/hardware';
import { modelResidencyManager } from '../../../src/services/modelResidency';
import type { ResidentSpec } from '../../../src/services/modelResidency/residents';
import { gpuHasRoomFor } from '../../../src/services/mnnGpuRoom';
import { setDeviceMemory, resetDeviceMemory, makeResident } from '../../harness/deviceMemory';

const MB = 1 / 1024;
const phone = (oldMB: number, kernelMB?: number) =>
  setDeviceMemory({ platform: 'android', totalGB: 7.2, availGB: oldMB * MB, kernelAvailGB: kernelMB === undefined ? undefined : kernelMB * MB });

const PICTURE: ResidentSpec = { key: 'image', type: 'image', sizeMB: 2373, dirtyMemory: true };
const OTHERS: [string, ResidentSpec][] = [
  ['a chat model that prefers a copy', { key: 'text', type: 'text', sizeMB: 1800, prefersCopy: true }],
  ['a chat model of the other engine held in dirty memory', { key: 'text', type: 'text', sizeMB: 1800, dirtyMemory: true }],
  ['an Android video clip', { key: 'video', type: 'video', sizeMB: 2000, dirtyMemory: true, unloadsOthers: true, canEvict: () => false }],
  ['a voice', { key: 'tts', type: 'tts', sizeMB: 300 }],
  ['speech recognition', { key: 'whisper', type: 'whisper', sizeMB: 300 }],
];
const room = async (spec: ResidentSpec) => modelResidencyManager.makeRoomFor(spec);

describe('free memory for a picture', () => {
  afterEach(resetDeviceMemory);

  it('refuses the Galaxy S21 start that closed the app: 3,537 MB by the old reading, 2,962 MB really', async () => {
    await phone(3537, 2962);
    expect(await room(PICTURE)).toMatchObject({ fits: false, budgetMB: 2962 - 1024 });
  });

  it('admits the second picture on an Edge 30: 2,257 MB by the old reading, 3,827 MB really', async () => {
    await phone(2257, 3827);
    expect(await room(PICTURE)).toMatchObject({ fits: true, budgetMB: 3827 - 1024 });
  });

  it('plans which model to unload from the same reading the check uses', async () => {
    await phone(3900, 2500);
    const unload = makeResident({ key: 'text', type: 'text', sizeMB: 1000 });
    // 2,500 + 1,000 - 1,024 = 2,476 fits the picture alone, so the chat model goes; the old 3,900 kept it.
    expect(await room(PICTURE)).toMatchObject({ fits: true, evicted: ['text'], budgetMB: 2476 });
    expect(unload).toHaveBeenCalledTimes(1);
  });

  it('decides whether the graphics chip has room from it too', async () => {
    const model = { size: 1000 * 1024 * 1024 }; // needs 3,000 MB, and 1,024 stays free
    await phone(4500, 3900);
    expect(await gpuHasRoomFor(model)).toBe(false);
    await phone(3900, 4500);
    expect(await gpuHasRoomFor(model)).toBe(true);
  });

  it('keeps the usual reading when the phone does not report the kernel one', async () => {
    await phone(3537);
    expect(await room(PICTURE)).toMatchObject({ fits: true, budgetMB: 3537 - 1024 });
  });
});

describe('free memory for a LiteRT chat model', () => {
  afterEach(resetDeviceMemory);
  // Gemma 4 E4B on a OnePlus Nord 5 (11,297 MB), 30 Dec 2026: refused at 4,048 MB by the usual reading, while the
  // kernel had 6,237 MB. Loaded anyway, it left 2,130 MB.
  const GEMMA: ResidentSpec = { key: 'text', type: 'text', sizeMB: 5131, dirtyMemory: true, readsKernelMemory: true };
  const nord = (kernelMB: number) => setDeviceMemory({ platform: 'android', totalGB: 11297 * MB, availGB: 4048 * MB, kernelAvailGB: kernelMB * MB });

  it('admits the load the phone had room for', async () => {
    await nord(6237);
    expect(await room(GEMMA)).toMatchObject({ fits: true });
  });

  it('still refuses it when the kernel has less than it needs', async () => {
    await nord(4800);
    expect(await room(GEMMA)).toMatchObject({ fits: false });
  });
});

describe('every other load reads what it read before', () => {
  afterEach(resetDeviceMemory);

  for (const kernelMB of [1200, 5000]) {
    it.each(OTHERS)(`%s, with a picture model in memory, when the kernel says ${kernelMB} MB`, async (_name, spec) => {
      const decide = async (kernel?: number) => {
        await phone(3100, kernel);
        makeResident({ key: 'image', type: 'image', sizeMB: 900, dirtyMemory: true });
        return room(spec);
      };
      const before = await decide();
      expect(before.budgetMB).toBe(3100 + 900 - 1024);
      expect(await decide(kernelMB)).toEqual(before);
    });
  }

  it('so do the free memory shown to the person and the memory the chat engine plans with', async () => {
    await phone(3100, 1200);
    expect(Math.round(hardwareService.getAvailableMemoryGB() * 1024)).toBe(3100);
    expect((await hardwareService.getProcessMemory())?.availableMB).toBe(3100);
    expect(Math.round((await hardwareService.getAppMemoryUsage()).available / 1024 ** 2)).toBe(3100);
  });
});
