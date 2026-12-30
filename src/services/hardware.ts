import { Platform, NativeModules } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import RNFS from 'react-native-fs';
import { getBackendDevicesInfo } from 'llama.rn';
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
import { getGpuLayersForDevice, loadDevices } from './llmDeviceLimits';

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
// Hexagon NPU version of each Snapdragon the text engine (llama.rn ggml-hexagon) was run on; a chip not listed
// here is not offered the NPU until it has been checked.
const HEXAGON_ARCH: Record<number, number> = { 7675: 73, 8550: 73, 8635: 73, 8650: 75, 8750: 79, 8850: 81 };
// From v75 every text model runs on the NPU. On v73 the matrix unit has no FP16 and gave wrong answers until
// llama.rn .11 ran it in 8-bit (W8A8); there a model is offered only once it passed that gate against the CPU.
const MIN_TEXT_NPU_ARCH = 73;
const ALL_TEXT_MODELS_NPU_ARCH = 75;
/**
 * Models that passed the .11 W8A8 gate on Hexagon v73 (the length sweep and KLD against the CPU):
 * LFM3-VL-2B Q4_K_M — Nord 5 (SM8635) 5/5, KLD 0.0199, top-1 91.5%; Galaxy S23 Ultra (SM8550) 5/5 (27 Dec 2026).
 */
const V73_NPU_PASSED_MODELS: readonly RegExp[] = [/lfm-?3.*q4_k_m/i];

/** Whether the text NPU of a chip with this Hexagon version answers right with this model, and why not when it doesn't. */
export function textNpuPassed(arch: number | undefined, model: string | undefined): { ok: boolean; reason?: string } {
  if (arch === undefined) return { ok: false };
  if (arch < MIN_TEXT_NPU_ARCH) return { ok: false, reason: "This phone's NPU gives wrong answers with text models, so they run on the GPU or CPU." };
  if (arch >= ALL_TEXT_MODELS_NPU_ARCH) return { ok: true };
  if (model && V73_NPU_PASSED_MODELS.some(re => re.test(model))) return { ok: true };
  return { ok: false, reason: "On this phone's NPU only models checked against the CPU run, and this one has not been checked yet, so it runs on the GPU or CPU." };
}
// The GPUs whose replies through Vulkan matched the same phone's CPU, by the name their driver gives. A GPU not
// listed here is not offered until it has been checked: a Pixel 10's PowerVR answered "The capital of France
// is88888888" without any error, where a Galaxy S24's Xclipse 940 was right (Test Lab, 26 Dec 2026).
const VULKAN_GPUS_THAT_ANSWER_RIGHT = /xclipse/i;
// Adreno 6xx and older: the driver cannot build the engine's OpenCL programs. Its
// compiler crashed the whole app on a Galaxy A52s (642L) and S21 FE (660), and failed on a Galaxy S21 Ultra (660),
// where every reply then ran on the CPU (Test Lab, 26 Dec 2026). Told by the name the engine lists ("QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) 642L"). Engines up
// to b13705.8 list no name; their GPU build runs on only one such chip, the 7 Gen 1 (SM7450, Adreno 644).
const ADRENO_THAT_CANNOT_BUILD = /adreno\(tm\) [1-6]\d\d/i;
const SNAPDRAGON_7GEN1 = 7450;
/** A device as the engine lists it. `description`, the GPU's own name, comes with engines after b13705.8. */
type EngineDevice = { deviceName: string; description?: string };
class HardwareService {
  private cachedDeviceInfo: DeviceInfoType | null = null;
  /** Android's `MemAvailable`, read together with availableMemory; null on iOS. */
  private kernelAvailableBytes: number | null = null;
  private cachedSoCInfo: SoCInfo | null = null;
  /** The chip an Android phone reports ('SM8650-AB', 'Tensor G4'); empty until getDeviceInfo has answered. */
  chipName = '';
  private cachedImageRecommendation: ImageModelRecommendation | null = null;
  /** Why this GPU cannot be trusted as it is: only a model that matched the CPU here runs on it. */
  private gpuNeedsCheck: 'wrong_answers' | 'driver_crash' | null = null;
  private cachedGpuCapability: { supported: boolean; device?: string; reason?: string } | null = null;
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
        'Your device has limited memory. Only the smallest models will work well.';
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
      return { recommendedBackend: coreml, recommendedModels: ['2-1-base-palettized', 'v1-5-palettized'], bannerText: 'SD 2.1 Palettized recommended \u2014 best quality for your device', compatibleBackends: [coreml] };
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
    if (socInfo.qnnVariant === '8gen2') suffix = 'NPU models for fastest inference';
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
    const arch = soc.vendor === 'qualcomm' ? await this.getHexagonArch() : undefined;
    const matched = arch !== undefined && chipMatchedCpu(useAppStore.getState(), model, INFERENCE_BACKENDS.HTP);
    const npu = matched ? { ok: true } : textNpuPassed(arch, model);
    const hasNpu = HTP_ENABLED && soc.hasNPU && npu.ok;
    return { hasNpu, hasGpu: gpu.supported, ...(!hasNpu && npu.reason ? { npuReason: npu.reason } : {}) };
  }

  /**
   * The chips worth trying for text models: those the engine can use here. Whether one computes a model as the CPU
   * does is found on the phone, by comparing them (chipCheck), not looked up. Left out are only the chips the
   * engine has no library for, and the GPUs it never runs. A GPU whose driver took the app down is worth trying
   * only `apart`, in a process of its own (chipProbe).
   */
  async getChipsToTry(apart = false): Promise<{ hasNpu: boolean; hasGpu: boolean }> {
    if (Platform.OS !== 'android') return { hasNpu: false, hasGpu: false };
    const [soc, gpu] = await Promise.all([this.getSoCInfo(), this.findGpu()]);
    const arch = soc.vendor === 'qualcomm' ? await this.getHexagonArch() : undefined;
    return { hasNpu: HTP_ENABLED && soc.hasNPU && arch !== undefined, hasGpu: gpu.supported && (apart || this.gpuNeedsCheck !== 'driver_crash') };
  }

  /** Whether this chip's NPU is known to get text wrong with this model. Released apps offered it there, so it may still be the saved choice. */
  async textNpuAnswersWrong(model?: string): Promise<boolean> {
    const arch = await this.getHexagonArch();
    return arch !== undefined && !textNpuPassed(arch, model).ok && !chipMatchedCpu(useAppStore.getState(), model, INFERENCE_BACKENDS.HTP);
  }

  /** Whether this chip's NPU takes the prepared search model: one file runs on Hexagon v73 and every later one. */
  async runsNpuSearch(): Promise<boolean> {
    return Platform.OS === 'android' && (await this.getHexagonArch()) !== undefined;
  }

  private async getHexagonArch(): Promise<number | undefined> {
    const chip = await this.getSnapdragonNumber();
    return chip === undefined ? undefined : HEXAGON_ARCH[chip];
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
    const gpu = await this.findGpu();
    if (!gpu.supported || !this.gpuNeedsCheck || chipMatchedCpu(useAppStore.getState(), model, INFERENCE_BACKENDS.OPENCL)) return gpu;
    return { supported: false, reason: this.gpuNeedsCheck };
  }

  private async findGpu(): Promise<{ supported: boolean; device?: string; reason?: string }> {
    if (this.cachedGpuCapability) return this.cachedGpuCapability;
    if (Platform.OS !== 'android') return { supported: false, reason: 'not_android' };
    try {
      const chip = await this.getSnapdragonNumber();
      const snapdragon = chip !== undefined || (await DeviceInfo.getHardware()).toLowerCase().includes('qcom');
      // Their GPU (Adreno 730) gives wrong answers: garbled replies on a OnePlus 10T and a Galaxy S22 Ultra
      // that the same phones' CPU got right (Test Lab, 26 Dec 2026). Adreno 740 and 750 answer correctly.
      this.gpuNeedsCheck = chip !== undefined && FLAGSHIP_8GEN1.has(chip) ? 'wrong_answers' : null;
      const { totalMemory } = await this.getDeviceInfo();
      if (getGpuLayersForDevice(totalMemory, 1) === 0) return (this.cachedGpuCapability = { supported: false, reason: 'not_enough_memory' });
      // The engine has a GPU build only for some chips: a Snapdragon without i8mm (6 Gen 3, 778G) loads one
      // that has no GPU. Its own device list is what says so.
      const devices: EngineDevice[] = await getBackendDevicesInfo();
      if (!devices.length) return { supported: false, reason: 'detection_failed' };
      const vulkan = (device: EngineDevice) =>
        /^vulkan/i.test(device.deviceName) && VULKAN_GPUS_THAT_ANSWER_RIGHT.test(device.description ?? '');
      const gpu = devices.find(device => (snapdragon ? /opencl/i.test(device.deviceName) : vulkan(device)));
      if (gpu && snapdragon && (chip === SNAPDRAGON_7GEN1 || ADRENO_THAT_CANNOT_BUILD.test(gpu.description ?? ''))) {
        this.gpuNeedsCheck = 'driver_crash';
      }
      return (this.cachedGpuCapability = gpu
        ? { supported: true, device: gpu.deviceName }
        : { supported: false, reason: 'engine_has_no_gpu' });
    } catch { return (this.cachedGpuCapability = { supported: false, reason: 'detection_failed' }); }
  }

  /** The chips an Android load names (see loadDevices), with this phone's own GPU when layers go to it. */
  async loadDevices(gpuLayers: number): Promise<{ devices?: string[] }> {
    return loadDevices(gpuLayers, gpuLayers > 0 ? (await this.findGpu()).device : undefined);
  }
}
export const hardwareService = new HardwareService();
