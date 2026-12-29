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
  type EngineRuntime,
  type PhoneFacts,
  type RoutePlan,
} from '@offgrid/models';
import type { GeneratedImage, InferenceBackend } from '../types';
import { hardwareService } from './hardware';
import { sdCppRunsOnCpu } from './sdCppPlacement';
import logger from '../utils/logger';

/** How llama.rn starts a reason when it moved a model to the CPU itself. */
export const ENGINE_CPU_REASON_PREFIX = /^Ran on the CPU: /;

/**
 * The engine's own reason for moving a model to the CPU, as a sentence to show. A lowercase tag before a colon
 * ("<tag>: this model answers wrongly on the GPU, ...") is dropped so only the sentence remains. Empty when none.
 */
export function engineFallbackSentence(reason: string | undefined): string {
  let s = String(reason ?? '').replace(ENGINE_CPU_REASON_PREFIX, '').trim();
  const tagged = /^[a-z0-9 ]+: (.+)$/.exec(s);
  if (tagged) s = tagged[1].trim();
  if (!s) return '';
  s = s[0].toUpperCase() + s.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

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

/** The engine and chip the app asks for when it draws with this backend: the plan every picture is held against.
 *  `mnnOnGpu` is mnnUsesGpu() for the person's setting. */
export function imagePlace(backend: string, mnnOnGpu: boolean): { runtime: EngineRuntime; device: EngineDevice } | undefined {
  if (!(backend in IMAGE_ENGINES)) return undefined;
  const ask: Record<PhoneImageBackend, () => EngineDevice> = {
    mnn: () => (mnnOnGpu ? 'opencl' : 'cpu'),
    qnn: () => 'hexagon',
    coreml: () => (hardwareService.preferGpuForImageGen() ? 'metal' : 'ane'),
    sd: () => (Platform.OS === 'ios' ? 'metal' : sdCppRunsOnCpu(Platform.OS, facts?.vendor) ? 'cpu' : 'vulkan'),
  };
  const key = backend as PhoneImageBackend;
  return { runtime: IMAGE_ENGINES[key].runtime, device: ask[key]() };
}

/**
 * Where one image ran, against the plan. MNN and sd.cpp name the chip that drew it, because both can move on their
 * own; MNN without OpenCL runs on the CPU and QNN on the Hexagon NPU. Core ML never says which chip it used, so it
 * stays "unknown" beside the chip it was asked for, and a load that moved from the GPU to the Neural Engine is named.
 */
export function imageRanOn(
  backend: string,
  useOpenCL: boolean,
  drawn: Pick<GeneratedImage, 'device' | 'requestedDevice'> = {},
): EngineRanOn | undefined {
  const place = imagePlace(backend, useOpenCL);
  if (!facts || !place) return undefined;
  const engine = IMAGE_ENGINES[backend as PhoneImageBackend];
  const plan = planRoute(
    { type: 'image', model: '', engine: engine.runtime, input: {}, provider: { allow_fallbacks: true, prefer_devices: [place.device] } },
    { ...phoneEngines(facts), model: unsizedModel('image', '', engine.format) },
  );
  const step = plan.steps[0];
  if (!step) return undefined;
  const ran: EngineDevice | undefined =
    drawn.device ?? (backend === 'qnn' ? 'hexagon' : backend === 'mnn' && !useOpenCL ? 'cpu' : undefined);
  const askedElsewhere = drawn.requestedDevice && drawn.requestedDevice !== step.device
    ? `The model did not load on ${step.device}, so ${drawn.requestedDevice} was asked for.`
    : undefined;
  return engineRanOn(step, undefined, ran, undefined, askedElsewhere);
}
