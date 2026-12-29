/**
 * Which chat models killed the app while loading on the GPU or the NPU (Android). A graphics driver
 * can abort the whole app (S25 Ultra, OpenCL error -54), which no fallback catches: the choice of chip
 * was kept, so the app died again on every load. Such a model runs on the CPU, and says so, until the
 * person picks the chip again.
 */
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';
import { loadCrashGuard, type LoadCrashGuard } from './loadCrashGuard';

const guards: Partial<Record<InferenceBackend, LoadCrashGuard>> = {
  [INFERENCE_BACKENDS.OPENCL]: loadCrashGuard('offgrid.llm.gpuLoadInFlight', 'offgrid.llm.gpuCrashedModels'),
  [INFERENCE_BACKENDS.HTP]: loadCrashGuard('offgrid.llm.npuLoadInFlight', 'offgrid.llm.npuCrashedModels'),
};

export async function crashedOnAccelerator(backend: InferenceBackend, modelPath: string): Promise<boolean> {
  return (await guards[backend]?.crashed())?.includes(modelPath) ?? false;
}

export async function acceleratorLoadStarted(backend: InferenceBackend, modelPath: string): Promise<void> {
  await guards[backend]?.started(modelPath);
}

export async function acceleratorLoadEnded(backend: InferenceBackend): Promise<void> {
  await guards[backend]?.ended();
}

/** The chip died with this model while it was tried apart from the app: the model stays off it, as if it had closed the app. */
export async function acceleratorDied(backend: InferenceBackend, modelPath: string): Promise<void> {
  await guards[backend]?.died(modelPath);
}

/** Give the chip another try. True when a model had crashed on it. */
export async function forgetAcceleratorCrashes(backend: InferenceBackend): Promise<boolean> {
  return (await guards[backend]?.forget()) ?? false;
}
