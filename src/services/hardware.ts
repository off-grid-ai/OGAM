import { NativeModules, Platform } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import RNFS from 'react-native-fs';
import { appleChip, gpuVerdict, hexagonArch, phone, qualcommPictureBuild, socVendor, textNpuBlock, type GpuVerdict, type PhoneIdentity, type LiteRtNpu } from '@ogai/react-native';
import logger from '../utils/logger';
import {
  DeviceInfo as DeviceInfoType,
  ModelRecommendation,
  SoCInfo,
  ImageModelRecommendation,
} from '../types';
import { MODEL_RECOMMENDATIONS, RECOMMENDED_MODELS } from '../constants';
import { withRemoteCatalog } from '../stores/modelCatalogStore';
import { useAppStore } from '../stores/appStore';
import { chipMatchedCpu } from '../utils/measuredChips';
import { INFERENCE_BACKENDS } from '../types';
import { HTP_ENABLED } from '../config/featureFlags';
import { sdCppRunsOnCpu } from './sdCppPlacement';

/** The engine's own name for a GPU, as OGAI-E names it. */
const gpuName = (device: string | undefined): 'opencl' | 'vulkan' => (/^vulkan/i.test(device ?? '') ? 'vulkan' : 'opencl');

class HardwareService {
  private cachedDeviceInfo: DeviceInfoType | null = null;
  /** Android's `MemAvailable`, read together with availableMemory; null on iOS. */
  private kernelAvailableBytes: number | null = null;
  private cachedSoCInfo: SoCInfo | null = null;
  /** The chip an Android phone reports ('SM8650-AB', 'Tensor G4'); empty until getDeviceInfo has answered. */
  chipName = '';
  private cachedImageRecommendation: ImageModelRecommendation | null = null;
  async getDeviceInfo(): Promise<DeviceInfoType> {
    if (this.cachedDeviceInfo) {
      return this.cachedDeviceInfo;
    }
    const [
      totalMemory,
      usedMemory,
      deviceModel,
      systemName,
      systemVersion,
      isEmulator,
    ] = await Promise.all([
      DeviceInfo.getTotalMemory(),
      DeviceInfo.getUsedMemory(),
      DeviceInfo.getModel(),
      DeviceInfo.getSystemName(),
      DeviceInfo.getSystemVersion(),
      DeviceInfo.isEmulator(),
    ]);
    if (Platform.OS === 'android') this.chipName = await this.fetchSoCModel();
    this.cachedDeviceInfo = {
      totalMemory,
      usedMemory,
      availableMemory: await this.computeAvailableBytes(totalMemory, usedMemory),
      deviceModel,
      systemName,
      systemVersion,
      isEmulator,
    };
    logger.log(`[WIRE-DEVICE] ${JSON.stringify({ platform: Platform.OS, ...this.cachedDeviceInfo })}`); // [WIRE] real device caps (drives onboarding recs + memory budget)
    return this.cachedDeviceInfo;
  }
  /**
   * Real free memory the system can hand out RIGHT NOW. On Android this reads
   * `MemAvailable` from /proc/meminfo (what the kernel will give without
   * swapping) — NOT `total − thisApp'sUsage`, which ignores every other app and
   * the OS and wildly over-reports on a loaded device (the cause of the OOM
   * freeze: the budget thought ~11GB was free when ~1.3GB was). Falls back to
   * total − used if /proc is unreadable or on iOS.
   */
  private async computeAvailableBytes(totalMemory: number, usedMemory: number): Promise<number> {
    // PREFER the real per-process headroom from DeviceMemoryModule — the only
    // number that means "the OS will actually give this process this much before
    // jetsam" (iOS os_proc_available_memory, which reflects the increased-memory
    // entitlement; Android ActivityManager.availMem). One uniform contract across
    // platforms. Fall back to Android /proc, then total−used (a known over-report,
    // last resort) so the budget degrades gracefully if the module is absent.
    const proc = await this.readProcessAvailableBytes();
    if (proc != null) return proc;
    const sys = await this.readSystemAvailableBytes();
    return sys != null ? sys : totalMemory - usedMemory;
  }
  /** Pages the whole phone can still hand out (iOS). null when the native module does not report it. */
  async getSystemAvailableBytes(): Promise<number | null> {
    const mod = NativeModules.DeviceMemoryModule;
    if (!mod?.getMemoryInfo) return null;
    try {
      const bytes = Number((await mod.getMemoryInfo())?.systemAvailableBytes);
      return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
    } catch {
      return null;
    }
  }
  /** Real per-process available memory (bytes) via the native module — same on
   *  iOS and Android. null when the module is unavailable. */
  private async readProcessAvailableBytes(): Promise<number | null> {
    const mod = NativeModules.DeviceMemoryModule;
    if (!mod?.getMemoryInfo) return null;
    try {
      const info = await mod.getMemoryInfo();
      logger.log(`[WIRE-RAM] ${JSON.stringify({ platform: Platform.OS, info })}`); // [WIRE] raw DeviceMemoryModule shape from-device
      const kernel = Number(info?.kernelAvailableBytes);
      this.kernelAvailableBytes = Number.isFinite(kernel) && kernel > 0 ? kernel : null;
      const bytes = Number(info?.processAvailableBytes);
      if (!Number.isFinite(bytes) || bytes <= 0) return null;
      // iOS also reports what the whole phone can still hand out. The app's own headroom can be
      // large while the phone is short of pages, and then the OS kills the app: never fit past
      // the smaller of the two.
      const system = Number(info?.systemAvailableBytes);
      return Number.isFinite(system) && system > 0 ? Math.min(bytes, system) : bytes;
    } catch {
      this.kernelAvailableBytes = null;
      return null;
    }
  }
  /**
   * The full per-process memory picture (MB) for diagnostics: what iOS will still let
   * this process allocate (available), its current footprint, and the derived process
   * LIMIT (available + footprint) — the number that explains a "not enough memory"
   * refusal on a high-RAM device (it's the OS cap on the app, not the physical RAM).
   * null when the native module is unavailable.
   */
  async getProcessMemory(): Promise<{ availableMB: number; footprintMB: number; limitMB: number } | null> {
    const mod = NativeModules.DeviceMemoryModule;
    if (!mod?.getMemoryInfo) return null;
    try {
      const info = await mod.getMemoryInfo();
      const availB = Number(info?.processAvailableBytes) || 0;
      const footB = Number(info?.footprintBytes) || 0;
      const MB = 1024 * 1024;
      return {
        availableMB: Math.round(availB / MB),
        footprintMB: Math.round(footB / MB),
        limitMB: Math.round((availB + footB) / MB),
      };
    } catch {
      return null;
    }
  }

  private async readSystemAvailableBytes(): Promise<number | null> {
    if (Platform.OS !== 'android') return null;
    try {
      const meminfo = await RNFS.readFile('/proc/meminfo', 'utf8');
      const match = /MemAvailable:\s+(\d+)\s*kB/.exec(meminfo);
      if (match) return Number.parseInt(match[1], 10) * 1024;
    } catch {
      /* /proc unreadable — fall back to the DeviceInfo estimate */
    }
    return null;
  }
  async refreshMemoryInfo(): Promise<DeviceInfoType> {
    // Force fresh fetch of all memory info
    const [totalMemory, usedMemory] = await Promise.all([
      DeviceInfo.getTotalMemory(),
      DeviceInfo.getUsedMemory(),
    ]);
    if (!this.cachedDeviceInfo) {
      await this.getDeviceInfo();
    }
    if (this.cachedDeviceInfo) {
      this.cachedDeviceInfo.totalMemory = totalMemory;
      this.cachedDeviceInfo.usedMemory = usedMemory;
      this.cachedDeviceInfo.availableMemory = await this.computeAvailableBytes(totalMemory, usedMemory);
    }
    return this.cachedDeviceInfo!;
  }
  /**
   * Get app-specific memory usage (more accurate for tracking model memory)
   * Note: This is system memory, native allocations may not be fully reflected
   */
  async getAppMemoryUsage(): Promise<{
    used: number;
    available: number;
    total: number;
  }> {
    const total = await DeviceInfo.getTotalMemory();
    const used = await DeviceInfo.getUsedMemory();
    return {
      used,
      // ONE owner for "how much can we still allocate". Was `total - used`: device-wide free RAM,
      // which on a 12GB iPhone read ~10.9GB while the process ceiling was ~6.3GB. The model-load gate
      // reads this figure, so an oversized model was approved and iOS killed the app. Android has no
      // per-process cap, which is why only iOS died. computeAvailableBytes already gets this right.
      available: await this.computeAvailableBytes(total, used),
      total,
    };
  }
  getTotalMemoryGB(): number {
    if (!this.cachedDeviceInfo) {
      DeviceInfo.getTotalMemory()
        .then(mem => {
          if (this.cachedDeviceInfo) {
            this.cachedDeviceInfo.totalMemory = mem;
          }
        })
        .catch(error =>
          console.warn('Failed to fetch total memory in background:', error),
        );
      return 4; // Safe default until cache is populated
    }
    return this.cachedDeviceInfo.totalMemory / (1024 * 1024 * 1024);
  }
  getAvailableMemoryGB(): number {
    if (!this.cachedDeviceInfo) {
      DeviceInfo.getTotalMemory()
        .then(mem => {
          if (this.cachedDeviceInfo) {
            this.cachedDeviceInfo.totalMemory = mem;
            this.cachedDeviceInfo.availableMemory =
              mem - (this.cachedDeviceInfo.usedMemory || 0);
          }
        })
        .catch(error =>
          console.warn(
            'Failed to fetch available memory in background:',
            error,
          ),
        );
      return 2; // Safe default until cache is populated
    }
    return this.cachedDeviceInfo.availableMemory / (1024 * 1024 * 1024);
  }
  /**
   * Free memory for a picture model. Android's usual figure (getAvailableMemoryGB) is up to 0.6 GB too high on
   * a fresh start and 0.7 to 1.9 GB too low after an NPU picture (Test Lab, 29 Dec 2026), so pictures read the
   * kernel's own, and so do LiteRT chat models (residents.ts). The other chat engine, video and voice keep the
   * usual figure until their loads are measured against this one.
   */
  getPictureMemoryGB(): number {
    return this.kernelAvailableBytes === null ? this.getAvailableMemoryGB() : this.kernelAvailableBytes / (1024 * 1024 * 1024);
  }
  getModelRecommendation(): ModelRecommendation {
    const totalRamGB = this.getTotalMemoryGB();
    // Find the appropriate recommendation tier
    const tier =
      MODEL_RECOMMENDATIONS.memoryToParams.find(
        t => totalRamGB >= t.minRam && totalRamGB < t.maxRam,
      ) || MODEL_RECOMMENDATIONS.memoryToParams[0];
    // Filter recommended models based on device capability
    const compatibleModels = withRemoteCatalog('text', RECOMMENDED_MODELS).filter(
      m => m.minRam <= totalRamGB,
    ).map(m => m.id);
    let warning: string | undefined;
    if (totalRamGB < 4) {
      warning =
        'Your device has limited memory. Only small models will work well.';
    } else if (this.cachedDeviceInfo?.isEmulator) {
      warning = 'Running in emulator. Performance may be significantly slower.';
    }
    return {
      recommendedQuantization: tier.quantization,
      recommendedModels: compatibleModels,
      warning,
    };
  }
  formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
  }
  getModelTotalSize(model: { fileSize?: number; size?: number; mmProjFileSize?: number }): number {
    return (model.fileSize || model.size || 0) + (model.mmProjFileSize || 0);
  }
  formatModelSize(model: { fileSize?: number; size?: number; mmProjFileSize?: number }): string {
    return this.formatBytes(this.getModelTotalSize(model));
  }
  /** This phone, by the name our engine timings use: the device id on an iPhone, the chip on Android. */
  get timedPhone(): string {
    return Platform.OS === 'ios' ? DeviceInfo.getDeviceId() : this.chipName;
  }
  async getSoCInfo(): Promise<SoCInfo> {
    if (this.cachedSoCInfo) return this.cachedSoCInfo;
    const identity = await this.identity();
    const vendor = socVendor(identity);
    if (vendor === 'apple') {
      this.cachedSoCInfo = { vendor, hasNPU: true, appleChip: appleChip(identity.machine) ?? (this.getTotalMemoryGB() >= 6 ? 'A15' : 'A14') };
      return this.cachedSoCInfo;
    }
    const qnnVariant =
      vendor === 'qualcomm' ? qualcommPictureBuild(identity.socModel) : undefined;
    this.cachedSoCInfo = {
      vendor,
      hasNPU: vendor === 'qualcomm' && !!qnnVariant,
      qnnVariant,
    };
    logger.log(`[WIRE-DEVICE-SOC] ${JSON.stringify({ hardware: identity.hardware, model: identity.model, ...this.cachedSoCInfo })}`); // [WIRE] real SoC/NPU detection (drives qnn image-backend gate)
    return this.cachedSoCInfo;
  }
  /** What the phone says about itself, as OGAI-E reads it. */
  private async identity(): Promise<PhoneIdentity> {
    try {
      return (await phone()).identity;
    } catch {
      return { os: Platform.OS === 'ios' ? 'ios' : 'android' }; // The engine's own part is missing from this build.
    }
  }
  private async fetchSoCModel(): Promise<string> {
    return (await this.identity()).socModel ?? '';
  }
  private getIosImageRec(chip: SoCInfo['appleChip'], ramGB: number): ImageModelRecommendation {
    const coreml = 'coreml';
    if ((chip === 'A17Pro' || chip === 'A18' || chip === 'A19') && ramGB >= 6)
      // SDXL is NOT recommended (nor offered) on iOS \u2014 its ~7 GB dirty Core ML footprint jetsams
      // even top-tier devices (see coreMLModelBrowser). SD 2.1 Palettized (6-bit, ANE) is the
      // best-quality model that loads safely, so big devices get it as the top pick.
      return { recommendedBackend: coreml, recommendedModels: ['2-1-base-palettized', 'v1-5-palettized'], bannerText: 'SD 2.1 Palettized recommended \u2014 high quality for your device', compatibleBackends: [coreml] };
    if ((chip === 'A15' || chip === 'A16') && ramGB >= 6)
      return { recommendedBackend: coreml, recommendedModels: ['v1-5-palettized', '2-1-base-palettized'], bannerText: 'SD 1.5 or SD 2.1 Palettized recommended', compatibleBackends: [coreml] };
    return { recommendedBackend: coreml, recommendedModels: ['v1-5-palettized', '2-1-base-palettized'], bannerText: 'SD 1.5 or SD 2.1 Palettized recommended for your device', compatibleBackends: [coreml] };
  }
  private getQualcommImageRec(socInfo: SoCInfo): ImageModelRecommendation {
    let label: string;
    if (socInfo.qnnVariant === '8gen2') label = 'flagship';
    else if (socInfo.qnnVariant === '8gen1') label = '';
    else label = 'lightweight ';

    let suffix: string;
    if (socInfo.qnnVariant === '8gen2') suffix = 'NPU models for quick pictures';
    else if (socInfo.qnnVariant === '8gen1') suffix = 'NPU models supported';
    else suffix = 'lightweight NPU models recommended';
    return { recommendedBackend: 'qnn', qnnVariant: socInfo.qnnVariant, bannerText: `Snapdragon ${label}\u2014 ${suffix}`, compatibleBackends: ['qnn', 'mnn'] };
  }
  async getImageModelRecommendation(): Promise<ImageModelRecommendation> {
    if (this.cachedImageRecommendation) return this.cachedImageRecommendation;
    const socInfo = await this.getSoCInfo();
    const ramGB = this.getTotalMemoryGB();
    let rec: ImageModelRecommendation;
    if (Platform.OS === 'ios') {
      rec = this.getIosImageRec(socInfo.appleChip, ramGB);
    } else if (socInfo.vendor === 'qualcomm' && socInfo.hasNPU) {
      rec = this.getQualcommImageRec(socInfo);
    } else if (socInfo.vendor === 'qualcomm') {
      rec = {
        recommendedBackend: 'mnn',
        bannerText:
          'GPU models recommended \u2014 your Snapdragon doesn\u2019t support NPU acceleration',
        compatibleBackends: ['mnn'],
      };
    } else {
      rec = {
        recommendedBackend: 'mnn',
        bannerText:
          'GPU models recommended \u2014 NPU requires Snapdragon 888+',
        compatibleBackends: ['mnn'],
      };
    }
    if (ramGB < 4) {
      rec.warning = 'Low RAM \u2014 expect slower performance';
    }
    rec.sdCppOnCpu = sdCppRunsOnCpu(Platform.OS, socInfo.vendor);
    this.cachedImageRecommendation = rec;
    return rec;
  }
  getDeviceTier(): 'low' | 'medium' | 'high' | 'flagship' {
    const ramGB = this.getTotalMemoryGB();
    if (ramGB < 4) return 'low';
    if (ramGB < 6) return 'medium';
    if (ramGB < 8) return 'high';
    return 'flagship';
  }
  /**
   * The device's llama.rn hardware-acceleration options, composed ONCE from the same
   * probes the Inference-Backend settings use: NPU/HTP (Qualcomm Hexagon, gated by the
   * HTP feature flag) and the GPU (OpenCL on Adreno, Vulkan elsewhere). This is the single source for "can
   * this device go faster than CPU?", so the settings screen and the chat acceleration
   * tip agree instead of each re-deriving it.
   */
  async getAccelerationCapability(model?: string): Promise<{ hasNpu: boolean; hasGpu: boolean; npuReason?: string }> {
    if (Platform.OS !== 'android') return { hasNpu: false, hasGpu: false };
    const [soc, gpu] = await Promise.all([this.getSoCInfo(), this.getGpuCapability(model)]);
    const blocked = await this.textNpuBlockedBecause(model);
    const hasNpu = HTP_ENABLED && soc.hasNPU && !blocked;
    const checked = soc.vendor === 'qualcomm' && hexagonArch(await this.fetchSoCModel()) !== undefined;
    return { hasNpu, hasGpu: gpu.supported, ...(!hasNpu && blocked && checked ? { npuReason: blocked } : {}) };
  }

  /**
   * The chips worth trying for text models: those the engine can use here. Whether one computes a model as the CPU
   * does is found on the phone, by comparing them (chipCheck), not looked up. Left out are only the chips the
   * engine has no library for, and the GPUs it never runs. A GPU whose driver took the app down is worth trying
   * only `apart`, in a process of its own (chipProbe).
   */
  async getChipsToTry(apart = false): Promise<{ hasNpu: boolean; hasGpu: boolean }> {
    if (Platform.OS !== 'android') return { hasNpu: false, hasGpu: false };
    const [soc, socModel, asIs, checked] = await Promise.all([this.getSoCInfo(), this.fetchSoCModel(), this.gpu(false), this.gpu(true)]);
    const crashes = !asIs.supported && asIs.reason === 'driver_crash';
    return { hasNpu: HTP_ENABLED && soc.hasNPU && hexagonArch(socModel) !== undefined, hasGpu: checked.supported && (apart || !crashes) };
  }

  /** Whether this chip's NPU is known to get text wrong with this model. Released apps offered it there, so it may still be the saved choice. */
  async textNpuAnswersWrong(model?: string): Promise<boolean> {
    return hexagonArch(await this.fetchSoCModel()) !== undefined && !!(await this.textNpuBlockedBecause(model));
  }

  /** OGAI-E's rule for this chip and model, unless the person compared them with the CPU here and they matched. */
  private async textNpuBlockedBecause(model?: string): Promise<string | undefined> {
    if (chipMatchedCpu(useAppStore.getState(), model, INFERENCE_BACKENDS.HTP)) return undefined;
    return textNpuBlock(await this.fetchSoCModel(), model);
  }

  /** Whether this chip's NPU takes the prepared search model: one file runs on Hexagon v73 and every later one. */
  async runsNpuSearch(): Promise<boolean> {
    return Platform.OS === 'android' && hexagonArch(await this.fetchSoCModel()) !== undefined;
  }

  /** This phone's NPU for LiteRT models, as OGAI-E's own checks found it. llama.cpp has no path to these NPUs. */
  async getLiteRtNpu(): Promise<LiteRtNpu | undefined> {
    if (Platform.OS !== 'android') return undefined;
    return phone().then(facts => facts.liteRtNpu, () => undefined);
  }

  /**
   * The GPU chat can really run on here, by the name the engine lists it under: OpenCL on a Snapdragon, Vulkan
   * on another chip whose GPU was checked. Never Vulkan on a Snapdragon: on an Adreno 735 it was slower than the
   * CPU and lost the device mid-run (OnePlus Nord 5, 26 Dec 2026).
   */
  async getGpuCapability(model?: string): Promise<{ supported: boolean; device?: string; reason?: string }> {
    return this.gpu(chipMatchedCpu(useAppStore.getState(), model, INFERENCE_BACKENDS.OPENCL));
  }

  /** The GPU as OGAI-E's placement names it, for any engine job that wants one. Undefined when there is none to use. */
  async gpuChip(model?: string): Promise<'metal' | 'opencl' | 'vulkan' | undefined> {
    if (Platform.OS === 'ios') return 'metal';
    const { supported, device } = await this.getGpuCapability(model);
    return supported ? gpuName(device) : undefined;
  }

  /** OGAI-E's verdict on this phone's GPU. `matched`: it was compared with the CPU here, and was right. */
  private async gpu(matched: boolean): Promise<GpuVerdict> {
    if (Platform.OS !== 'android') return { supported: false, reason: 'not_android' };
    try {
      const { identity, llamaDevices } = await phone();
      return gpuVerdict(identity, llamaDevices, matched);
    } catch {
      return { supported: false, reason: 'detection_failed' };
    }
  }

  /** The GPU to compare with the CPU here, whether or not it was compared before. */
  async gpuToTry(): Promise<'opencl' | 'vulkan' | undefined> {
    const gpu = await this.gpu(true);
    return gpu.supported ? gpuName(gpu.device) : undefined;
  }
}
export const hardwareService = new HardwareService();
