import { Platform } from 'react-native';
import { phone, type EngineDevice } from '@ogai/react-native';
import { useAppStore } from '../stores/appStore';
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';
import logger from '../utils/logger';
import { chipAnswersModelWrongly } from '../utils/measuredChips';
import { crashedOnAccelerator } from './acceleratorCrashes';
import { hardwareService } from './hardware';
import { BYTES_PER_GB, getGpuLayersForDevice } from './llmDeviceLimits';

type Accelerator = Exclude<EngineDevice, 'cpu'>;

/** The chips one chat model may load on, first choice first, and what kept it off the chosen one. */
export interface ChatPlacement {
  devices: EngineDevice[];
  /** Layers for each chip on the list that is not the CPU. */
  gpuLayers: Partial<Record<Accelerator, number>>;
  /** Android: the chip setting this load tries, so a load that kills the app can be blamed on it. */
  chip: InferenceBackend | null;
  /** Loading on this chip closed the app before. */
  crashedChip: InferenceBackend | null;
  /** This chip answered the model wrongly when it was measured. */
  wrongChip: InferenceBackend | null;
}

const onCpu: ChatPlacement = { devices: ['cpu'], gpuLayers: {}, chip: null, crashedChip: null, wrongChip: null };

/** The chips on the list that get layers, in order, with the CPU behind them. */
function chips(chip: InferenceBackend | null, wanted: [Accelerator, number][]): ChatPlacement {
  const used = wanted.filter(([, layers]) => layers > 0);
  return used.length ? { ...onCpu, chip, devices: [...used.map(([device]) => device), 'cpu'], gpuLayers: Object.fromEntries(used) } : onCpu;
}

/** Whether this model stays off the chosen chip: it closed the app on it before, or answered it wrongly when measured. */
async function keptOff(chip: InferenceBackend, modelPath: string): Promise<ChatPlacement | null> {
  const crashed = await crashedOnAccelerator(chip, modelPath);
  if (!crashed && !chipAnswersModelWrongly(useAppStore.getState(), modelPath, chip)) return null;
  logger.warn(`[LLM] ${chip} ${crashed ? 'closed the app while loading this model before' : 'answered wrongly with this model when it was measured'} — running on CPU`);
  return { ...onCpu, ...(crashed ? { crashedChip: chip } : { wrongChip: chip }) };
}

/** Where a chat model goes: the person's chip, when this phone and this model allow it. */
export async function placeChatModel(model: { path: string; bytes: number; projectorBytes: number; gpuLayers: number }): Promise<ChatPlacement> {
  const { totalMemory, availableMemory } = await hardwareService.getDeviceInfo();
  // Android reads free memory now (device info keeps the value from when the app started), less the
  // vision projector, which loads into memory right after the model.
  const availableBytes = Platform.OS === 'android'
    ? (await hardwareService.getAppMemoryUsage()).available - model.projectorBytes
    : availableMemory;
  const layers = getGpuLayersForDevice(totalMemory, model.gpuLayers, { modelBytes: model.bytes, availableBytes });
  if (layers !== model.gpuLayers) logger.log(`[LLM] GPU layers capped (${(totalMemory / BYTES_PER_GB).toFixed(1)}GB RAM, ${Platform.OS}): ${model.gpuLayers} → ${layers}`);
  if (layers <= 0) return onCpu;
  if (Platform.OS !== 'android') return chips(null, [['metal', layers]]);

  const { settings } = useAppStore.getState();
  const chip = settings.inferenceBackend ?? INFERENCE_BACKENDS.CPU;
  if (chip !== INFERENCE_BACKENDS.HTP && chip !== INFERENCE_BACKENDS.OPENCL) return onCpu;
  if (chip === INFERENCE_BACKENDS.HTP && await hardwareService.textNpuAnswersWrong(model.path)) {
    logger.warn('[LLM] NPU requested but it is not checked for this model on this chip, falling back to CPU');
    return onCpu;
  }
  const gpu = await hardwareService.gpuChip(model.path);
  if (chip === INFERENCE_BACKENDS.OPENCL && !gpu) {
    logger.warn('[LLM] GPU requested but this phone has none the engine can use, falling back to CPU');
    return onCpu;
  }
  const off = await keptOff(chip, model.path);
  if (off) return off;
  // The GPU steps in for an NPU that fails to load the model. A phone where the engine has no NPU at all stays on
  // the CPU: nobody chose the GPU there, and nothing says it is right for this model.
  const steppingIn = chip !== INFERENCE_BACKENDS.HTP || (await phone()).llamaDevices.some(({ deviceName }) => deviceName.startsWith('HTP'));
  const onGpu: [Accelerator, number][] = gpu && steppingIn ? [[gpu, layers]] : [];
  // The NPU has no Adreno layer cap: it takes what was asked for.
  return chips(chip, chip === INFERENCE_BACKENDS.HTP ? [['hexagon', settings.gpuLayers ?? 99], ...onGpu] : onGpu);
}
