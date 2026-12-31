/**
 * HardwareService — additional branch coverage.
 *
 * Targets: getAvailableMemoryGB background fetch .then (cache populated),
 * estimateImageModelRam (2.5x), getCpuCoreCount (parse + non-android + catch),
 * getRecommendedThreadCount, and getGpuCapability (cache, non-android,
 * compatible/incompatible GPU, detection failure).
 */

import { Platform, NativeModules } from 'react-native';
import { hardwareService } from '../../../src/services/hardware';
import DeviceInfo from 'react-native-device-info';
import RNFS from 'react-native-fs';

const mockedDeviceInfo = DeviceInfo as jest.Mocked<typeof DeviceInfo>;
const mockedRNFS = RNFS as jest.Mocked<typeof RNFS>;

const resetCaches = () => {
  (hardwareService as any).cachedDeviceInfo = null;
  (hardwareService as any).cachedSoCInfo = null;
  (hardwareService as any).cachedImageRecommendation = null;
};

describe('HardwareService — branch coverage', () => {
  const originalOS = Platform.OS;
  const originalVersion = Platform.Version;

  beforeEach(() => {
    jest.clearAllMocks();
    resetCaches();
  });

  /** Platform.Version is a non-writable getter under the RN jest mock, so set it
   *  via defineProperty rather than plain assignment (which silently no-ops). */
  const setIosVersion = (v: string) => {
    Object.defineProperty(Platform, 'Version', { configurable: true, writable: true, value: v });
  };

  afterEach(() => {
    Platform.OS = originalOS;
    setIosVersion(originalVersion as string);
    delete (NativeModules as any).OgaiDevice;
  });

  /** Force hardwareService.getTotalMemoryGB() to a fixed value via the cache. */
  const setTotalRamGB = (gb: number) => {
    (hardwareService as any).cachedDeviceInfo = {
      totalMemory: gb * 1024 * 1024 * 1024,
      usedMemory: 0,
      availableMemory: gb * 1024 * 1024 * 1024,
    };
  };

  // ── getAvailableMemoryGB background fetch .then (lines 133-139) ───────────
  describe('getAvailableMemoryGB background fetch', () => {
    it('returns the 2GB default and updates cache in the .then callback', async () => {
      mockedDeviceInfo.getTotalMemory.mockResolvedValue(16 * 1024 * 1024 * 1024);

      const result = hardwareService.getAvailableMemoryGB();
      expect(result).toBe(2); // safe default until cache populated

      // Populate cache before the background promise resolves to exercise the
      // `if (this.cachedDeviceInfo)` true branch that sets totalMemory + availableMemory
      (hardwareService as any).cachedDeviceInfo = {
        totalMemory: 8 * 1024 * 1024 * 1024,
        usedMemory: 3 * 1024 * 1024 * 1024,
        availableMemory: 5 * 1024 * 1024 * 1024,
      };
      await new Promise(r => setTimeout(r, 10));

      const cache = (hardwareService as any).cachedDeviceInfo;
      expect(cache.totalMemory).toBe(16 * 1024 * 1024 * 1024);
      // availableMemory = mem - usedMemory
      expect(cache.availableMemory).toBe(16 * 1024 * 1024 * 1024 - 3 * 1024 * 1024 * 1024);
    });

    it('uses usedMemory||0 fallback when usedMemory is undefined', async () => {
      mockedDeviceInfo.getTotalMemory.mockResolvedValue(10 * 1024 * 1024 * 1024);
      hardwareService.getAvailableMemoryGB();
      (hardwareService as any).cachedDeviceInfo = {
        totalMemory: 4 * 1024 * 1024 * 1024,
        availableMemory: 2 * 1024 * 1024 * 1024,
        // usedMemory intentionally omitted → `|| 0`
      };
      await new Promise(r => setTimeout(r, 10));
      expect((hardwareService as any).cachedDeviceInfo.availableMemory).toBe(10 * 1024 * 1024 * 1024);
    });
  });

  // ── preferGpuForImageGen + estimateImageModelRam (compute-path aware) ──────
  describe('preferGpuForImageGen', () => {
    it('is true on iOS 26 with enough RAM (8GB-class → GPU works, ANE fails)', () => {
      Platform.OS = 'ios';
      setIosVersion('26.0');
      setTotalRamGB(8);
      expect(hardwareService.preferGpuForImageGen()).toBe(true);
    });

    it('is false on iOS 26 with low RAM (6GB → GPU OOMs, fall back to ANE)', () => {
      Platform.OS = 'ios';
      setIosVersion('26.0');
      setTotalRamGB(6);
      expect(hardwareService.preferGpuForImageGen()).toBe(false);
    });

    it('is false on iOS < 26 (ANE works well there)', () => {
      Platform.OS = 'ios';
      setIosVersion('18.0');
      setTotalRamGB(8);
      expect(hardwareService.preferGpuForImageGen()).toBe(false);
    });

    it('is false on Android', () => {
      Platform.OS = 'android';
      setTotalRamGB(12);
      expect(hardwareService.preferGpuForImageGen()).toBe(false);
    });
  });

  describe('estimateImageModelRam', () => {
    it('budgets 2.5x on Android (ONNX/QNN reserves accelerator memory)', () => {
      Platform.OS = 'android';
      expect(hardwareService.estimateImageModelRam({ fileSize: 2_000_000_000 })).toBe(5_000_000_000);
    });

    it('budgets 2.5x on the iOS GPU path (8GB / iOS 26)', () => {
      Platform.OS = 'ios';
      setIosVersion('26.0');
      setTotalRamGB(8);
      expect(hardwareService.estimateImageModelRam({ fileSize: 2_000_000_000 })).toBe(5_000_000_000);
    });

    it('budgets 1.8x on the iOS ANE path (6GB / iOS 26)', () => {
      Platform.OS = 'ios';
      setIosVersion('26.0');
      setTotalRamGB(6);
      expect(hardwareService.estimateImageModelRam({ fileSize: 2_000_000_000 })).toBe(3_600_000_000);
    });

    it('includes mmproj in the budget (Android 2.5x)', () => {
      Platform.OS = 'android';
      expect(
        hardwareService.estimateImageModelRam({ fileSize: 1_000_000_000, mmProjFileSize: 1_000_000_000 }),
      ).toBe(5_000_000_000);
    });
  });

  // ── getGpuCapability (lines 369-380) ───────────────────────────────────
  describe('getGpuCapability', () => {
    it('returns not_android on non-android', async () => {
      Platform.OS = 'ios';
      expect(await hardwareService.getGpuCapability()).toEqual({
        supported: false,
        reason: 'not_android',
      });
    });

    /** The app just started on this Android phone: OGAI-E reads a phone once, so each phone is its own start. */
    const startOn = (phone: { hardware?: string; totalGB?: number; identity?: () => Promise<unknown> }) => {
      let service!: typeof hardwareService;
      let engine!: { getBackendDevicesInfo: jest.Mock };
      const identity = jest.fn(phone.identity ?? (async () => ({ hardware: phone.hardware, totalMemoryBytes: (phone.totalGB ?? 8) * 1024 ** 3 })));
      // React Native looks these two up when they are used, which is after this start: they are set in both places.
      const android = (RN: { Platform: { OS: string }; NativeModules: Record<string, unknown> }) => {
        RN.Platform.OS = 'android';
        RN.NativeModules.OgaiDevice = { identity };
      };
      android({ Platform, NativeModules });
      jest.isolateModules(() => {
        android(require('react-native'));
        engine = require('llama.rn');
        service = require('../../../src/services/hardware').hardwareService;
      });
      return { service, engine, identity };
    };

    it('offers the GPU of a Snapdragon, and asks the phone once', async () => {
      const { service, identity } = startOn({ hardware: 'qcom-adreno' });
      expect(await service.getGpuCapability()).toEqual({ supported: true, device: 'GPUOpenCL' });
      expect(await service.getGpuCapability()).toEqual({ supported: true, device: 'GPUOpenCL' });
      expect(identity).toHaveBeenCalledTimes(1);
    });

    it.each(['arm-mali-g78', 'exynos-generic'])('has no GPU on a %s phone whose engine lists only OpenCL (it runs on Adreno only)', async hardware => {
      expect(await startOn({ hardware }).service.getGpuCapability()).toEqual({ supported: false, reason: 'engine_has_no_gpu' });
    });

    it('has no GPU to offer where memory allows it no layers (a 6 GB phone)', async () => {
      const { service } = startOn({ hardware: 'qcom', totalGB: 5.2 });
      expect(await service.getGpuCapability()).toEqual({ supported: false, reason: 'not_enough_memory' });
    });

    it('asks the engine again when it could not say which chips it has', async () => {
      const { service, engine } = startOn({ hardware: 'qcom' });
      engine.getBackendDevicesInfo.mockResolvedValueOnce([]);
      expect(await service.getGpuCapability()).toEqual({ supported: false, reason: 'detection_failed' });
      expect(await service.getGpuCapability()).toEqual({ supported: true, device: 'GPUOpenCL' });
    });

    it('offers no GPU when the phone will not say what it is', async () => {
      const { service } = startOn({ identity: () => Promise.reject(new Error('hw error')) });
      expect(await service.getGpuCapability()).toEqual({ supported: false, reason: 'detection_failed' });
    });
    });

  // ── readSystemAvailableBytes via computeAvailableBytes (lines 72-82) ──────
  describe('computeAvailableBytes / readSystemAvailableBytes', () => {
    const setupBase = () => {
      mockedDeviceInfo.getUsedMemory.mockResolvedValue(3 * 1024 * 1024 * 1024);
      mockedDeviceInfo.getModel.mockReturnValue('Test');
      mockedDeviceInfo.getSystemName.mockReturnValue('Android');
      mockedDeviceInfo.getSystemVersion.mockReturnValue('14');
      mockedDeviceInfo.isEmulator.mockResolvedValue(false);
    };

    it('reads MemAvailable from /proc/meminfo on android', async () => {
      Platform.OS = 'android';
      setupBase();
      mockedDeviceInfo.getTotalMemory.mockResolvedValue(8 * 1024 * 1024 * 1024);
      mockedRNFS.readFile.mockResolvedValue('MemTotal: 1 kB\nMemAvailable:    2097152 kB\n' as any);

      const info = await hardwareService.getDeviceInfo();
      // 2097152 kB * 1024 = 2 GB
      expect(info.availableMemory).toBe(2097152 * 1024);
    });

    it('falls back to total-used when /proc/meminfo is unreadable', async () => {
      Platform.OS = 'android';
      setupBase();
      mockedDeviceInfo.getTotalMemory.mockResolvedValue(8 * 1024 * 1024 * 1024);
      mockedRNFS.readFile.mockRejectedValue(new Error('no proc'));

      const info = await hardwareService.getDeviceInfo();
      expect(info.availableMemory).toBe(8 * 1024 * 1024 * 1024 - 3 * 1024 * 1024 * 1024);
    });

    it('falls back to total-used when MemAvailable line is absent', async () => {
      Platform.OS = 'android';
      setupBase();
      mockedDeviceInfo.getTotalMemory.mockResolvedValue(8 * 1024 * 1024 * 1024);
      mockedRNFS.readFile.mockResolvedValue('MemTotal: 100 kB\n' as any);

      const info = await hardwareService.getDeviceInfo();
      expect(info.availableMemory).toBe(8 * 1024 * 1024 * 1024 - 3 * 1024 * 1024 * 1024);
    });
  });
});
