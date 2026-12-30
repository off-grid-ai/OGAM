import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { addPictureEngine, type AppPictureEngine, type AppPictureRuntime } from '@ogai/react-native';

/**
 * Local Dream, the one engine this app still carries itself (libstable_diffusion_core.so): Android's picture models
 * for the CPU and GPU (MNN) and for a Snapdragon's NPU. Its licence keeps it out of OGAI-E's packages, so the app adds
 * it to run() here; planning, falling back, stopping and saying where a picture ran are run()'s, as for every engine.
 */
const native = () => NativeModules.LocalDreamModule;

interface NativeProgress {
  step: number;
  totalSteps: number;
  previewPath?: string;
}

/** False after the phone said a model is still in use, so its memory is not free. */
let memoryIsBack = true;
const release = async (): Promise<void> => {
  memoryIsBack = (await native().unloadModel()) !== false;
};

/** Give the memory back with `unload`, or ask the phone again when it said no the last time. Says whether it is back. */
export async function pictureMemoryIsBack(unload: () => Promise<void>): Promise<boolean> {
  await (memoryIsBack ? unload() : release());
  return memoryIsBack;
}

const engineFor = (backend: AppPictureRuntime): AppPictureEngine => ({
  load: async ({ folder }, device) => {
    await native().loadModel({ modelPath: folder, backend });
    return { device };
  },
  draw: async (job, device, onStep) => {
    const heard = new NativeEventEmitter(native()).addListener('LocalDreamProgress', ({ step, totalSteps, previewPath }: NativeProgress) =>
      onStep({ step, total: totalSteps, ...(previewPath ? { preview: previewPath } : {}) }),
    );
    try {
      return await native().generateImage({
        prompt: job.prompt,
        negativePrompt: job.negativePrompt,
        steps: job.steps,
        guidanceScale: job.guidance,
        seed: job.seed,
        width: job.width,
        height: job.height,
        previewInterval: job.previewEvery,
        useOpenCL: device === 'opencl',
        outputPath: job.path,
      });
    } finally {
      heard.remove();
    }
  },
  stop: () => native().cancelGeneration(),
  release,
});

if (Platform.OS === 'android') {
  addPictureEngine('mnn', engineFor('mnn'));
  addPictureEngine('qnn', engineFor('qnn'));
}

/** Whether the GPU has already prepared this MNN model. The first picture without it takes minutes longer. */
export async function gpuIsPrepared(modelPath: string): Promise<boolean> {
  return Platform.OS !== 'android' || (await native()?.hasOpenCLCache(modelPath)) !== false;
}

/** Have the GPU prepare an MNN model again at its next picture. Says how many files were removed. */
export async function prepareGpuAgain(modelPath: string): Promise<number> {
  return Platform.OS === 'android' ? (await native()?.clearOpenCLCache(modelPath)) ?? 0 : 0;
}
