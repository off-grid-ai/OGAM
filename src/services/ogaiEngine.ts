import { Platform } from 'react-native';
import { liteRtNpuDriverSentence, phone } from '@ogai/react-native';
import type { EngineDevice, EngineRanOn, PhoneFacts } from '@offgrid/models';
import type { GeneratedImage, InferenceBackend } from '../types';
import { hardwareService } from './hardware';
import logger from '../utils/logger';

/**
 * OGAI-E on the phone: the shared router's view of this phone (what the app ships, what the chip
 * offers, what it cannot use and why) and where each generation ran against that plan. The engines
 * themselves are unchanged; this only routes and reports through the same contract as the desktop.
 */

let facts: PhoneFacts | null = null;
let loading: Promise<PhoneFacts> | null = null;
let hexagonArch: number | undefined;

/** What this phone reports about itself, read once (the SoC does not change while the app runs). */
export function loadPhoneFacts(): Promise<PhoneFacts> {
  loading ??= (async () => {
    const soc = await hardwareService.getSoCInfo();
    const os = Platform.OS === 'ios' ? 'ios' : 'android';
    const gpu = os === 'android' ? (await hardwareService.getGpuCapability()).device ?? '' : '';
    const npu = await hardwareService.getLiteRtNpu();
    hexagonArch = await phone().then(here => here.hexagonArch, () => undefined);
    facts = { os, vendor: soc.vendor, hexagon: soc.vendor === 'qualcomm' && soc.hasNPU, opencl: /opencl/i.test(gpu), vulkan: /vulkan/i.test(gpu), tensorTpu: !!npu?.usable };
    const blocked = npu && liteRtNpuDriverSentence(npu);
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

/** The Snapdragon NPU's version, for llamaDeviceRow. Undefined on other phones, and before loadPhoneFacts() finishes. */
export const phoneHexagonArch = (): number | undefined => hexagonArch;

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

/**
 * Where a chat reply ran, as OGAI-E said. On a Pixel 10 or 11 whose NPU driver is too old the NPU would have led, so
 * every reply names it and why.
 */
export function chatRanOn(ran: EngineRanOn | undefined): EngineRanOn | undefined {
  const reason = facts?.tensorTpuBlocked;
  if (!ran || !reason || ran.fallback_from.some(({ device }) => device === 'tensor-tpu')) return ran;
  return { ...ran, fallback_from: [...ran.fallback_from, { runtime: 'litert-lm', device: 'tensor-tpu', reason }] };
}

/** Where one image ran and why it moved, as OGAI-E's run() said. Undefined for one made before run() drew them. */
export const imageRanOn = (drawn: GeneratedImage & { ranOn?: EngineRanOn }): EngineRanOn | undefined => drawn.ranOn;
