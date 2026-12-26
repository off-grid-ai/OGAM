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
function chatPlan(current: PhoneFacts, liteRT: boolean, setting: InferenceBackend | undefined): RoutePlan {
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

/** The image engines the phone app runs, as the router names them. */
const IMAGE_ENGINES = {
  mnn: { runtime: 'mnn', format: 'mnn' },
  qnn: { runtime: 'qnn', format: 'qnn-bin' },
  coreml: { runtime: 'coreml', format: 'mlpackage' },
  sd: { runtime: 'sd.cpp', format: 'gguf' },
} as const;
type PhoneImageBackend = keyof typeof IMAGE_ENGINES;

/**
 * Whether an MNN picture asks for the GPU: the person's setting, on a phone whose GPU is known to draw. Qualcomm
 * only: Adreno 735, 3.5 s a step on the GPU and 15.6 s on the CPU (26 Dec 2026). Other GPUs are unmeasured, so they
 * stay on the CPU. False until loadPhoneFacts() finishes. (iOS has no MNN; its setting passes through.)
 */
export function mnnUsesGpu(setting: boolean | undefined): boolean {
  return (setting ?? true) && (Platform.OS === 'ios' || facts?.opencl === true);
}

/**
 * Where one image ran, against the plan. `reported` is the engine's own word: MNN names the chip that drew it,
 * because it can drop to the CPU on its own. MNN without OpenCL runs on the CPU and QNN on the Hexagon NPU. Core ML
 * and sd.cpp choose in native code and do not report it, so they say unknown rather than claim the GPU.
 */
export function imageRanOn(backend: string, useOpenCL: boolean, reported?: EngineDevice): EngineRanOn | undefined {
  if (!facts || !(backend in IMAGE_ENGINES)) return undefined;
  const engine = IMAGE_ENGINES[backend as PhoneImageBackend];
  const plan = planRoute(
    { type: 'image', model: '', engine: engine.runtime, input: {}, provider: { allow_fallbacks: true, prefer_devices: [useOpenCL ? 'opencl' : 'cpu'] } },
    { ...phoneEngines(facts), model: unsizedModel('image', '', engine.format) },
  );
  const step = plan.steps[0];
  if (!step) return undefined;
  const ran: EngineDevice | undefined =
    reported ?? (backend === 'qnn' ? 'hexagon' : backend === 'mnn' && !useOpenCL ? 'cpu' : undefined);
  return engineRanOn(step, undefined, ran);
}
