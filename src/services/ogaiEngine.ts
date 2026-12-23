import { Platform } from 'react-native';
import {
  engineRanOn,
  phoneEngines,
  phoneReportedDevice,
  planRoute,
  unsizedModel,
  type EngineDevice,
  type EngineRanOn,
  type PhoneFacts,
  type RoutePlan,
} from '@offgrid/models';
import type { InferenceBackend } from '../types';
import { hardwareService } from './hardware';
import logger from '../utils/logger';

/**
 * OGAI-E on the phone: the shared router's view of this phone (what the app ships, what the chip
 * offers, what it cannot use and why) and where each generation ran against that plan. The engines
 * themselves are unchanged; this only routes and reports through the same contract as the desktop.
 */

let facts: PhoneFacts | null = null;
let loading: Promise<PhoneFacts> | null = null;

/** What this phone reports about itself, read once (the SoC does not change while the app runs). */
export function loadPhoneFacts(): Promise<PhoneFacts> {
  loading ??= (async () => {
    const soc = await hardwareService.getSoCInfo();
    const os = Platform.OS === 'ios' ? 'ios' : 'android';
    const opencl = os === 'android' ? (await hardwareService.getOpenCLCapability()).supported : false;
    facts = { os, vendor: soc.vendor, hexagon: soc.vendor === 'qualcomm' && soc.hasNPU, opencl };
    logger.log(`[OGAI-E] phone facts ${JSON.stringify(facts)}`);
    return facts;
  })();
  return loading;
}

/** The facts once loaded; null before the first loadPhoneFacts() finishes. */
export function phoneFacts(): PhoneFacts | null {
  return facts;
}

const SETTING_DEVICE: Record<InferenceBackend, EngineDevice> = {
  cpu: 'cpu',
  opencl: 'opencl',
  htp: 'hexagon',
  metal: 'metal',
};

/** The chat plan for the active text engine, led by the person's backend setting, as every other path is. */
export function chatPlan(current: PhoneFacts, liteRT: boolean, setting: InferenceBackend | undefined): RoutePlan {
  const engine = liteRT ? 'litert-lm' : 'llama.cpp';
  return planRoute(
    {
      type: 'chat',
      model: '',
      engine,
      input: {},
      provider: { allow_fallbacks: true, ...(setting ? { prefer_devices: [SETTING_DEVICE[setting]] } : {}) },
    },
    { ...phoneEngines(current), model: unsizedModel('chat', '', liteRT ? 'litertlm' : 'gguf') },
  );
}

/**
 * Where one chat reply ran, against the plan. `backend` is the engine's own word for it ('OPENCL',
 * 'HTP', 'Metal', 'CPU', or LiteRT's 'GPU'/'NPU'). Undefined until the phone facts are loaded.
 */
export function chatRanOn(liteRT: boolean, setting: InferenceBackend | undefined, backend: string | undefined): EngineRanOn | undefined {
  if (!facts) return undefined;
  const step = chatPlan(facts, liteRT, setting).steps[0];
  if (!step) return undefined;
  return engineRanOn(step, backend, phoneReportedDevice(facts, backend));
}

/** A device as people say it on the phone: the NPU, the GPU or the CPU. */
export function deviceWord(device: EngineDevice | 'unknown'): string {
  if (device === 'cpu') return 'CPU';
  if (device === 'metal' || device === 'opencl' || device === 'vulkan') return 'GPU';
  if (device === 'unknown') return 'unknown chip';
  return 'NPU';
}
