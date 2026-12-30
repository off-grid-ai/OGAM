import { Platform } from 'react-native';
import {
  engineRanOn,
  phoneEngines,
  liteRtNpuChipFor,
  liteRtNpuDriverSentence,
  phoneReportedDevice,
  planRoute,
  unsizedModel,
  type EngineDevice,
  type EngineRanOn,
  type PhoneFacts,
  type RoutePlan,
} from '@offgrid/models';
import type { GeneratedImage, InferenceBackend } from '../types';
import type { DrawnImage } from './localDreamGenerator';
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
    const gpu = os === 'android' ? (await hardwareService.getGpuCapability()).device ?? '' : '';
    const npu = os === 'android' ? await hardwareService.getLiteRtPhone() : null;
    const tensorTpu = !!npu?.npuUsable && liteRtNpuChipFor(npu.soc)?.vendor === 'google-tensor';
    facts = { os, vendor: soc.vendor, hexagon: soc.vendor === 'qualcomm' && soc.hasNPU, opencl: /opencl/i.test(gpu), vulkan: /vulkan/i.test(gpu), tensorTpu };
    const blocked = npu ? liteRtNpuDriverSentence(npu) : null;
    if (blocked) facts.tensorTpuBlocked = blocked;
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

/** The chip a chat setting means on this phone. The setting is saved as 'opencl' for "GPU"; llama.cpp reaches
 *  some phones' GPU through Vulkan instead, known once loadPhoneFacts() has finished. */
export function settingDevice(setting: InferenceBackend, liteRT: boolean): EngineDevice {
  return setting === 'opencl' && !liteRT && facts?.vulkan ? 'vulkan' : SETTING_DEVICE[setting];
}

/** The chat plan for the active text engine, led by the person's backend setting, as every other path is.
 *  LiteRT is led by the chip it was asked for at load (its own setting, or the NPU for a Tensor build). */
function chatPlan(current: PhoneFacts, liteRT: boolean, setting: InferenceBackend | undefined, liteRTAsked?: string): RoutePlan {
  const engine = liteRT ? 'litert-lm' : 'llama.cpp';
  const asked = liteRT ? phoneReportedDevice(current, liteRTAsked) : setting ? settingDevice(setting, false) : undefined;
  return planRoute(
    {
      type: 'chat',
      model: '',
      engine,
      input: {},
      provider: { allow_fallbacks: true, ...(asked ? { prefer_devices: [asked] } : {}) },
    },
    { ...phoneEngines(current), model: unsizedModel('chat', '', liteRT ? 'litertlm' : 'gguf') },
  );
}

/**
 * Where one chat reply ran, against the plan. `backend` is the engine's own word for it ('OPENCL',
 * 'HTP', 'Metal', 'CPU', or LiteRT's 'GPU'/'NPU'), `movedBecause` why it left the planned chip. Undefined until the phone facts are loaded.
 */
export function chatRanOn(liteRT: boolean, setting: InferenceBackend | undefined, backend: string | undefined, more: { liteRTAsked?: string; movedBecause?: string } = {}): EngineRanOn | undefined {
  if (!facts) return undefined;
  const step = chatPlan(facts, liteRT, setting, more.liteRTAsked).steps[0];
  if (!step) return undefined;
  const ran = engineRanOn(step, backend, phoneReportedDevice(facts, backend), undefined, more.movedBecause);
  // A Pixel 10 or 11 whose NPU driver is too old: the NPU would have led, so every reply names it and why.
  if (!facts.tensorTpuBlocked) return ran;
  return { ...ran, fallback_from: [...ran.fallback_from, { runtime: 'litert-lm', device: 'tensor-tpu', reason: facts.tensorTpuBlocked }] };
}

/** Where one image ran and why it moved, as OGAI-E's run() said. Undefined for one made before run() drew them. */
export const imageRanOn = (drawn: GeneratedImage | DrawnImage): EngineRanOn | undefined =>
  'ranOn' in drawn ? drawn.ranOn : undefined;
