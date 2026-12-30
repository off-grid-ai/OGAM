import { Platform, NativeModules } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import RNFS from 'react-native-fs';
import { gpuVerdict, hexagonArch, phone, textNpuBlock, type GpuVerdict, type LlamaDeviceInfo, type PhoneIdentity } from '@ogai/react-native';
import { measuredImageMemory, type ImageMemoryPath } from './measuredImageMemory';
import logger from '../utils/logger';
import { IPHONE_INFERENCE_THREADS, type LiteRtPhone } from '@offgrid/models';
import { readPerformanceCoreCount } from './cpuTopologyReader';
// Access NativeModules.LocalDreamModule dynamically (not destructured)
// so it can be mocked in tests after module import.
const getLocalDreamModule = () => NativeModules.LocalDreamModule;
const getLiteRTModule = () => NativeModules.LiteRTModule;
import {
  DeviceInfo as DeviceInfoType,
  ModelRecommendation,
  SoCInfo,
  SoCVendor,
  ImageModelRecommendation,
} from '../types';
import { MODEL_RECOMMENDATIONS, RECOMMENDED_MODELS } from '../constants';
import { withRemoteCatalog } from '../stores/modelCatalogStore';
import { useAppStore } from '../stores/appStore';
import { chipMatchedCpu } from '../utils/measuredChips';
import { INFERENCE_BACKENDS } from '../types';
import { HTP_ENABLED } from '../config/featureFlags';
import { sdCppRunsOnCpu } from './sdCppPlacement';
import { getGpuLayersForDevice } from './llmDeviceLimits';

/** The engine's own name for a GPU, as OGAI-E names it. */
const gpuName = (device: string | undefined): 'opencl' | 'vulkan' => (/^vulkan/i.test(device ?? '') ? 'vulkan' : 'opencl');

/** sd.cpp image memory per byte of pack file, measured on device (see estimateImageModelRam). */
const SD_CPP_RAM_MULTIPLIER = 1.3;

/**
 * QNN variant tiers — mirrors local-dream's chipsetModelSuffixes map exactly.
 * Source: https://github.com/xororz/local-dream — Model.kt getChipsetSuffix()
 *
 * - 8gen2: SM8550, SM8650, SM8735, SM8750, SM8845, SM8850
 * - 8gen1: SM8450, SM8475
 * - min:   any other SM-prefixed chip (fallback, same as local-dream), except NPU_TOO_OLD
 */
const FLAGSHIP_8GEN2 = new Set([8550, 8650, 8735, 8750, 8845, 8850]);
const FLAGSHIP_8GEN1 = new Set([8450, 8475]);
/**
 * Snapdragons whose NPU cannot run picture models at all: the QNN libraries the app ships (2.39) start at Hexagon
 * v68, and Local Dream's README asks for v68 or newer. On a Galaxy S20 FE (8250) and a OnePlus Nord CE 2 Lite (6375)
 * the engine stops with "Unsupported SnapdragonModel by HTP backend" (Test Lab, 29 Dec 2026).
 * Older than v68 in Qualcomm's "Supported Snapdragon devices" table (docs.qualcomm.com, 80-63442-10) or LiteRT's
 * litert/vendors/qualcomm/supported_soc.csv; Qualcomm lists no Hexagon version for 4450. A chip in neither list
 * keeps its models.
 */
const NPU_TOO_OLD = new Set([8250, 8150, 7250, 7225, 7150, 7125, 6375, 6350, 6225, 6150, 6125, 6115, 4450, 4350, 4250]);
class HardwareService {
  private cachedDeviceInfo: DeviceInfoType | null = null;
  /** Android's `MemAvailable`, read together with availableMemory; null on iOS. */
  private kernelAvailableBytes: number | null = null;
  private cachedSoCInfo: SoCInfo | null = null;
  /** The chip an Android phone reports ('SM8650-AB', 'Tensor G4'); empty until getDeviceInfo has answered. */
  chipName = '';
  private cachedImageRecommendation: ImageModelRecommendation | null = null;
  /** What OGAI-E's chip rules read of this phone. */
  private cachedGpuFacts: { identity: PhoneIdentity; devices: LlamaDeviceInfo[] } | null = null;
  private cachedLiteRtPhone: Promise<LiteRtPhone> | null = null;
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
  canRunModel(
    parametersBillions: number,
    quantization: string = 'Q4_K_M',
  ): boolean {
    const availableMemoryGB = this.getAvailableMemoryGB();
    // Estimate model memory requirement
    // Q4_K_M uses ~0.5 bytes per parameter + overhead
    const bitsPerWeight = this.getQuantizationBits(quantization);
    const modelSizeGB = (parametersBillions * bitsPerWeight) / 8;
    // Need at least 1.5x the model size for safe operation
    const requiredMemory = modelSizeGB * 1.5;
    return availableMemoryGB >= requiredMemory;
  }
  estimateModelMemoryGB(
    parametersBillions: number,
    quantization: string = 'Q4_K_M',
  ): number {
    const bitsPerWeight = this.getQuantizationBits(quantization);
    return (parametersBillions * bitsPerWeight) / 8;
  }
  private getQuantizationBits(quantization: string): number {
    const bits: Record<string, number> = { Q2_K: 2.625, Q3_K_S: 3.4375, Q3_K_M: 3.4375, Q4_0: 4, Q4_K_S: 4.5, Q4_K_M: 4.5, Q5_K_S: 5.5, Q5_K_M: 5.5, Q6_K: 6.5, Q8_0: 8, F16: 16 };
    for (const [key, value] of Object.entries(bits)) {
      if (quantization.toUpperCase().includes(key)) return value;
    }
    return 4.5;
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
  estimateModelRam(model: { fileSize?: number; size?: number; mmProjFileSize?: number }, multiplier = 1.5): number {
    return this.getModelTotalSize(model) * multiplier;
  }
  /** Where this phone draws its pictures, for the memory measured there. */
  imageMemoryPath(): ImageMemoryPath {
    if (Platform.OS !== 'ios') return 'android';
    return this.preferGpuForImageGen() ? 'iphoneGpu' : 'neuralEngine';
  }

  /**
   * Whether iOS Core ML image generation should run on the GPU (vs the Neural
   * Engine). On iOS 26 the ANE is degraded for these palettized diffusion models:
   * on devices with enough RAM (e.g. iPhone 15 Pro, 8GB) the ANE load fails
   * outright, so GPU is the only working path; on smaller devices (e.g. iPhone
   * 15, 6GB) the GPU's system-RAM buffers OOM, so the ANE — slower, but a far
   * smaller system-RAM footprint — is the only path that fits. Pre-26 iOS keeps
   * the ANE (fast + low memory there). Android uses a different backend entirely.
   */
  preferGpuForImageGen(): boolean {
    if (Platform.OS !== 'ios') return false;
    const iosMajor = parseInt(String(Platform.Version), 10);
    if (Number.isNaN(iosMajor) || iosMajor < 26) return false;
    return this.getTotalMemoryGB() >= 7; // 8GB-class devices report ~7.4GB
  }

  /**
   * Image diffusion models hold a larger runtime working set than their file
   * size — UNet activations and VAE decode buffers. The multiplier tracks the
   * compute path: the GPU keeps buffers in system RAM (~2.5×), while the iOS
   * Neural Engine holds weights off-heap so its system-RAM footprint is far
   * smaller (~1.8×). Picking the multiplier from preferGpuForImageGen keeps the
   * residency estimate consistent with the path the model will actually load on,
   * so the gate doesn't refuse an ANE load that fits (nor admit a GPU load that
   * OOMs). Android (ONNX/QNN reserves accelerator memory up front) keeps 2.5×.
   * A model measured on a real phone uses that number instead (measuredImageMemory).
   */
  estimateImageModelRam(model: { id?: string; fileSize?: number; size?: number; mmProjFileSize?: number; backend?: string }): number {
    const measured = measuredImageMemory(model, this.imageMemoryPath());
    if (measured) return measured.needMB * 1024 * 1024;
    // sd.cpp packs carry their text encoders and VAE in the file and stream compute in segments:
    // RealVisXL Lightning Q4 (2.67 GB) peaked at 3.33 GB app memory on a OnePlus (SM8635, 2026-10-27),
    // 1.25x its file. 1.3x keeps that measurement with a little headroom; 2.5x refused it at 6.7 GB.
    if (model.backend === 'sd') return this.estimateModelRam(model, SD_CPP_RAM_MULTIPLIER);
    const multiplier = Platform.OS === 'ios' && !this.preferGpuForImageGen() ? 1.8 : 2.5;
    return this.estimateModelRam(model, multiplier);
  }
  formatModelRam(model: { fileSize?: number; size?: number; mmProjFileSize?: number }, multiplier = 1.5): string {
    return `~${(this.estimateModelRam(model, multiplier) / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  private detectAppleChip(deviceId: string): SoCInfo['appleChip'] {
    const match = /iPhone(\d+)/.exec(deviceId);
    if (!match) return undefined;
    const major = Number.parseInt(match[1], 10);
    if (major >= 17) return 'A18';
    if (major >= 16) return 'A17Pro';
    if (major >= 15) return 'A16';
    if (major >= 14) return 'A15';
    if (major >= 13) return 'A14';
    return undefined;
  }
  /** This phone, by the name our engine timings use: the device id on an iPhone, the chip on Android. */
  get timedPhone(): string {
    return Platform.OS === 'ios' ? DeviceInfo.getDeviceId() : this.chipName;
  }
  async getSoCInfo(): Promise<SoCInfo> {
    if (this.cachedSoCInfo) return this.cachedSoCInfo;
    if (Platform.OS === 'ios') {
      const ramGB = this.getTotalMemoryGB();
      const appleChip =
        this.detectAppleChip(DeviceInfo.getDeviceId()) ??
        (ramGB >= 6 ? 'A15' : 'A14');
      this.cachedSoCInfo = { vendor: 'apple', hasNPU: true, appleChip };
      return this.cachedSoCInfo;
    }
    const hardware = await DeviceInfo.getHardware();
    const model = DeviceInfo.getModel();
    const hw = hardware.toLowerCase();
    let vendor: SoCVendor = 'unknown';
    if (hw.includes('qcom')) vendor = 'qualcomm';
    else if (model.startsWith('Pixel')) vendor = 'tensor';
    else if (hw.includes('mt') || hw.includes('mediatek')) vendor = 'mediatek';
    else if (hw.includes('exynos') || hw.includes('samsungexynos'))
      vendor = 'exynos';
    const qnnVariant =
      vendor === 'qualcomm' ? await this.getQnnVariantFromSoC() : undefined;
    this.cachedSoCInfo = {
      vendor,
      hasNPU: vendor === 'qualcomm' && !!qnnVariant,
      qnnVariant,
    };
    logger.log(`[WIRE-DEVICE-SOC] ${JSON.stringify({ hardware, model, ...this.cachedSoCInfo })}`); // [WIRE] real SoC/NPU detection (drives qnn image-backend gate)
    return this.cachedSoCInfo;
  }
  private async getQnnVariantFromSoC(): Promise<
    '8gen2' | '8gen1' | 'min' | undefined
  > {
    const socModel = await this.fetchSoCModel();
    if (!socModel) return undefined;
    return this.classifySmNumber(socModel);
  }
  private async fetchSoCModel(): Promise<string> {
    try {
      const localDream = getLocalDreamModule();
      if (localDream?.getSoCModel) return await localDream.getSoCModel();
    } catch {
      /* native module unavailable */
    }
    return '';
  }
  private classifySmNumber(
    socModel: string,
  ): '8gen2' | '8gen1' | 'min' | undefined {
    const base = socModel.split('-')[0].toUpperCase();
    // Must start with SM — matches local-dream's getChipsetSuffix fallback
    if (!base.startsWith('SM')) return undefined;
    const smMatch = /^SM(\d+)/.exec(base);
    if (!smMatch) return undefined;
    const num = Number.parseInt(smMatch[1], 10);
    if (NPU_TOO_OLD.has(num)) return undefined;
    if (FLAGSHIP_8GEN2.has(num)) return '8gen2';
    if (FLAGSHIP_8GEN1.has(num)) return '8gen1';
    return 'min';
  }
  private getIosImageRec(chip: SoCInfo['appleChip'], ramGB: number): ImageModelRecommendation {
    const coreml = 'coreml';
    if ((chip === 'A17Pro' || chip === 'A18') && ramGB >= 6)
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
  async getCpuCoreCount(): Promise<number> {
    if (Platform.OS !== 'android') return 4;
    try {
      const cpuinfo = await RNFS.readFile('/proc/cpuinfo', 'utf8');
      const matches = cpuinfo.match(/^processor\s*:/gm);
      return matches ? matches.length : 4;
    } catch { return 4; }
  }
  /** The cores worth running inference on. Cached for the process: CPU topology cannot change while
   *  the app runs, and this sits on the model-load path. */
  private performanceCores: number | null = null;
  async getPerformanceCoreCount(): Promise<number> {
    if (Platform.OS !== 'android') return 0; // no sysfs; the caller keeps its own rule
    if (this.performanceCores !== null) return this.performanceCores;
    const cores = await this.getCpuCoreCount();
    const count = await readPerformanceCoreCount(cores);
    logger.log(`[CPU-SM] performance cores=${count} of ${cores}`);
    this.performanceCores = count;
    return count;
  }
  async getRecommendedThreadCount(): Promise<number> {
    const cores = await this.getCpuCoreCount();
    // Android: thread the PERFORMANCE cluster and nothing else. The old rule was 80% of every core,
    // which on an 8-core phone spilled two threads onto efficiency cores and ran slower than using
    // four — the case this replaces. Below two the topology read told us nothing useful, so fall
    // through to the generic rule rather than crippling the engine on a single thread.
    if (Platform.OS === 'android') {
      const fast = await this.getPerformanceCoreCount();
      if (fast >= 2) return Math.min(fast, cores);
    }
    // iOS: the thread count measured fastest on an iPhone (shared table).
    if (Platform.OS === 'ios') return IPHONE_INFERENCE_THREADS;
    return cores <= 4 ? cores : Math.floor(cores * 0.8);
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

  /**
   * This phone's chip and whether a vendor NPU runtime the app ships passed its native checks, for
   * the LiteRT NPU rules in @offgrid/models (which .litertlm runs here, where it loads). The Tensor
   * probe checks the SoC, Android 16+, the build, that LiteRT's dispatch library shipped in the APK,
   * and past crashes. Separate from getAccelerationCapability: llama.rn has no path to these NPUs.
   */
  getLiteRtPhone(): Promise<LiteRtPhone> {
    this.cachedLiteRtPhone ??= this.probeLiteRtNpu();
    return this.cachedLiteRtPhone;
  }

  private async probeLiteRtNpu(): Promise<LiteRtPhone> {
    const none: LiteRtPhone = { soc: null, npuUsable: false };
    const mod = getLiteRTModule();
    if (Platform.OS !== 'android' || !mod?.getNpuSupport) return none;
    try {
      const res: { supported: boolean; soc?: string | null; reason: string | null; driver?: string | null } = await mod.getNpuSupport();
      logger.log(`[WIRE-TPU] ${JSON.stringify(res)}`); // [WIRE] real NPU probe (gates NPU routing + the NPU model cards)
      return { soc: res.soc ?? null, npuUsable: res.supported, npuReason: res.reason ?? null, npuDriver: res.driver ?? null };
    } catch {
      return none;
    }
  }

  /** 8650 on an SM8650-AB. */
  private async getSnapdragonNumber(): Promise<number | undefined> {
    const match = /^SM(\d+)/.exec((await this.fetchSoCModel()).split('-')[0].toUpperCase());
    return match ? Number.parseInt(match[1], 10) : undefined;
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
      const { totalMemory } = await this.getDeviceInfo();
      // The app keeps more phones off the GPU than the engine must: up to 6 GB froze on Adreno.
      if (getGpuLayersForDevice(totalMemory, 1) === 0) return { supported: false, reason: 'not_enough_memory' };
      const { identity, devices } = this.cachedGpuFacts ?? await this.readGpuFacts();
      return gpuVerdict(identity, devices, matched);
    } catch {
      return { supported: false, reason: 'detection_failed' };
    }
  }

  private async readGpuFacts(): Promise<{ identity: PhoneIdentity; devices: LlamaDeviceInfo[] }> {
    const { llamaDevices: devices } = await phone();
    const facts = { identity: { os: 'android' as const, socModel: await this.fetchSoCModel(), hardware: await DeviceInfo.getHardware() }, devices };
    // An engine that listed nothing may answer next time.
    if (devices.length) this.cachedGpuFacts = facts;
    return facts;
  }

  /** The GPU to compare with the CPU here, whether or not it was compared before. */
  async gpuToTry(): Promise<'opencl' | 'vulkan' | undefined> {
    const gpu = await this.gpu(true);
    return gpu.supported ? gpuName(gpu.device) : undefined;
  }
}
export const hardwareService = new HardwareService();
