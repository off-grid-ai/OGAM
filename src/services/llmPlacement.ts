import { Platform } from 'react-native';
import { phone, type EngineDevice } from '@ogai/react-native';
import { useAppStore } from '../stores/appStore';
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';
import logger from '../utils/logger';
import { chipAnswersModelWrongly } from '../utils/measuredChips';
import { crashedOnAccelerator } from './loadCrashes';
import { hardwareService } from './hardware';

/** The chips one chat model may load on, first choice first, and what kept it off the chosen one. */
export interface ChatPlacement {
  devices: EngineDevice[];
  /** Loading on this chip closed the app before. */
  crashedChip: InferenceBackend | null;
  /** This chip answered the model wrongly when it was measured. */
  wrongChip: InferenceBackend | null;
}

const onCpu: ChatPlacement = { devices: ['cpu'], crashedChip: null, wrongChip: null };

const on = (...chips: EngineDevice[]): ChatPlacement => ({ ...onCpu, devices: [...chips, 'cpu'] });

/** Whether this model stays off the chosen chip: it closed the app on it before, or answered it wrongly when measured. */
async function keptOff(chip: InferenceBackend, modelPath: string): Promise<ChatPlacement | null> {
  const crashed = await crashedOnAccelerator(chip, modelPath);
  if (!crashed && !chipAnswersModelWrongly(useAppStore.getState(), modelPath, chip)) return null;
  logger.warn(`[LLM] ${chip} ${crashed ? 'closed the app while loading this model before' : 'answered wrongly with this model when it was measured'} — running on CPU`);
  return { ...onCpu, ...(crashed ? { crashedChip: chip } : { wrongChip: chip }) };
}

/** Where a chat model goes: the person's chip, when this phone and this model allow it. `layers`: how many they gave it. */
export async function placeChatModel(model: { path: string; layers: number }): Promise<ChatPlacement> {
  if (model.layers <= 0) return onCpu;
  if (Platform.OS !== 'android') return on('metal');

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
  const onGpu = gpu && steppingIn ? [gpu] : [];
  return chip === INFERENCE_BACKENDS.HTP ? on('hexagon', ...onGpu) : on(...onGpu);
}
