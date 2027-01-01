import { Platform } from 'react-native';
import { deviceWord, phone, type EngineDevice } from '@ogai/react-native';
import { useAppStore } from '../stores/appStore';
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';
import logger from '../utils/logger';
import { chipAnswersModelWrongly } from '../utils/measuredChips';
import { crashedOnAccelerator } from './loadCrashes';
import { hardwareService } from './hardware';
import { gpuLayersAsked } from './llmHelpers';
import { loadPhoneFacts, settingDevice } from './ogaiEngine';

/** The chips one chat model may load on, first choice first, and what kept it off the chosen one. */
export interface ChatPlacement {
  devices: EngineDevice[];
  /** Those of them this phone may use with this model. OGAI-E passes over the others and says why in `ran_on`. */
  allowed: EngineDevice[];
  /** One that is right for the phone and wrong for this model. */
  passedOver: { device: EngineDevice; reason: string }[];
  /** Loading on this chip closed the app before. */
  crashedChip: InferenceBackend | null;
  /** This chip answered the model wrongly when it was measured. */
  wrongChip: InferenceBackend | null;
}

const onCpu: ChatPlacement = { devices: ['cpu'], allowed: [], passedOver: [], crashedChip: null, wrongChip: null };

const on = (...chips: EngineDevice[]): ChatPlacement => ({ ...onCpu, devices: [...chips, 'cpu'], allowed: chips });
/** The chip was asked for and can't have the model: it goes on the CPU, and the reply can say why. */
const notOn = (chip: EngineDevice, reason?: string): ChatPlacement =>
  ({ ...onCpu, devices: [chip, 'cpu'], passedOver: reason ? [{ device: chip, reason }] : [] });

/** Whether this model stays off the chosen chip: it closed the app on it before, or answered it wrongly when measured. */
async function keptOff(chip: InferenceBackend, device: EngineDevice, modelPath: string): Promise<ChatPlacement | null> {
  const crashed = await crashedOnAccelerator(chip, modelPath);
  if (!crashed && !chipAnswersModelWrongly(useAppStore.getState(), modelPath, chip)) return null;
  logger.warn(`[LLM] ${chip} ${crashed ? 'closed the app while loading this model before' : 'answered wrongly with this model when it was measured'} — running on CPU`);
  // OGAI-E remembers the crashes itself.
  if (crashed) return { ...on(device), crashedChip: chip };
  return { ...notOn(device, `The ${deviceWord(device)} answers wrongly with this model.`), wrongChip: chip };
}

/** Where a chat model goes: the person's chip, when this phone and this model allow it. `layers`: how many they gave it. */
export async function placeChatModel(model: { path: string; layers: number }): Promise<ChatPlacement> {
  if (model.layers <= 0) return onCpu;
  if (Platform.OS !== 'android') return on('metal');

  const { settings } = useAppStore.getState();
  const chip = settings.inferenceBackend ?? INFERENCE_BACKENDS.CPU;
  if (chip !== INFERENCE_BACKENDS.HTP && chip !== INFERENCE_BACKENDS.OPENCL) return onCpu;
  await loadPhoneFacts(); // which GPU the setting means here
  const asked = settingDevice(chip, false);
  const refusal = chip === INFERENCE_BACKENDS.HTP ? await hardwareService.textNpuRefusal(model.path) : undefined;
  if (refusal) {
    logger.warn(`[LLM] NPU requested, falling back to CPU: ${refusal}`);
    return notOn(asked, refusal);
  }
  const gpu = await hardwareService.gpuChip(model.path);
  if (chip === INFERENCE_BACKENDS.OPENCL && !gpu) {
    logger.warn('[LLM] GPU requested but this phone has none the engine can use, falling back to CPU');
    return notOn(asked);
  }
  const off = await keptOff(chip, asked, model.path);
  if (off) return off;
  // The GPU steps in for an NPU that fails to load the model. A phone where the engine has no NPU at all stays on
  // the CPU: nobody chose the GPU there, and nothing says it is right for this model.
  const steppingIn = chip !== INFERENCE_BACKENDS.HTP || (await phone()).llamaDevices.some(({ deviceName }) => deviceName.startsWith('HTP'));
  const onGpu = gpu && steppingIn ? [gpu] : [];
  return chip === INFERENCE_BACKENDS.HTP ? on('hexagon', ...onGpu) : on(...onGpu);
}

/** Whether this model runs on the GPU or NPU, and whether it was meant to and can't: then it is much slower than they are used to. */
export async function chatModelChip(path: string): Promise<{ onChip: boolean; lostIt: boolean }> {
  const { devices, allowed, crashedChip } = await placeChatModel({ path, layers: gpuLayersAsked(useAppStore.getState().settings) });
  const onChip = allowed.length > 0 && !crashedChip;
  return { onChip, lostIt: devices.length > 1 && !onChip };
}
