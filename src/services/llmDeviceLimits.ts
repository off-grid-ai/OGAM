import { Platform } from 'react-native';

/** Pure hardware sizing rules used by the native GPU adapters. */

export const BYTES_PER_GB = 1024 * 1024 * 1024;
// Android layer caps for a model that does not fit in free memory (≤6GB→0, ≤8GB→12, >8GB→24).
const ANDROID_GPU_LAYER_CAPS: { maxGB: number; layers: number }[] = [{ maxGB: 4, layers: 0 }, { maxGB: 6, layers: 0 }, { maxGB: 8, layers: 12 }];
const ANDROID_GPU_LAYERS_FALLBACK = 24;

/**
 * iOS Metal uses UNIFIED memory: offloaded weights + the compute-graph
 * (sched_reserve) buffer + KV all draw from system RAM. Full offload (99 layers)
 * of a non-trivial model on a memory-tight device overflows the Metal allocation
 * → null buffer → SIGSEGV in lm_ggml_backend_metal_buffer_type_*alloc_buffer (the
 * #1 crash). Cap the offloaded layers so the weights fit free RAM minus a reserve
 * for the compute graph + KV + the app/OS. RESERVE is the tuning knob: raise it if
 * crashes persist on a device, lower it to claw back GPU speed.
 */
const GPU_RESERVE_BYTES = 1.6 * BYTES_PER_GB;

/**
 * Names the chip for an Android load: the CPU when no layers go elsewhere, otherwise the GPU, or the CPU
 * where there is no GPU driver. With no chip named, llama.rn also hands the model the NPU: it leaves the NPU
 * out only when the app was built on a machine with Qualcomm's Hexagon SDK. 0.0.136 was not: on a OnePlus
 * 10T the NPU crashed and no text model loaded, and on a Galaxy S23 GPU replies used the NPU too.
 */
export function loadDevices(gpuLayers: number, gpuDevice = 'GPUOpenCL'): { devices?: string[] } {
  if (Platform.OS !== 'android') return {};
  return { devices: gpuLayers <= 0 ? ['CPU'] : [gpuDevice, 'CPU'] };
}

/** Safe GPU layer count for the device + model. Skips GPU on ≤4 GB to prevent abort();
 *  caps iOS Metal offload to what fits free RAM so the buffer alloc can't overflow. */
export function getGpuLayersForDevice(
  totalMemoryBytes: number,
  requestedLayers: number,
  opts?: { modelBytes?: number; availableBytes?: number },
): number {
  const totalGB = totalMemoryBytes / BYTES_PER_GB;
  if (totalGB <= 4) return 0;

  // A model split between the GPU and the CPU is no faster than the CPU alone (Galaxy S24, 12 of
  // 24 layers), so one that fits goes on the GPU whole. The caps hold back only what does not fit;
  // they came from freezes on Adreno phones, and a phone they give 0 stays on the CPU.
  if (Platform.OS === 'android') {
    const tier = ANDROID_GPU_LAYER_CAPS.find(t => totalGB <= t.maxGB);
    const maxLayers = tier ? tier.layers : ANDROID_GPU_LAYERS_FALLBACK;
    const fits = !!opts?.modelBytes && !!opts.availableBytes
      && opts.modelBytes <= opts.availableBytes - GPU_RESERVE_BYTES;
    if (maxLayers > 0 && fits) return requestedLayers;
    return Math.min(requestedLayers, maxLayers);
  }

  // iOS: cap Metal offload by free RAM vs model size (see GPU_RESERVE_BYTES).
  if (Platform.OS === 'ios' && opts?.modelBytes && opts?.availableBytes) {
    const weightBudget = opts.availableBytes - GPU_RESERVE_BYTES;
    if (weightBudget <= 0) return 0; // no headroom → run on CPU rather than crash
    if (opts.modelBytes <= weightBudget) return requestedLayers; // fits → full offload
    return Math.max(0, Math.floor(requestedLayers * (weightBudget / opts.modelBytes)));
  }
  return requestedLayers;
}
