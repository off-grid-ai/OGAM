/**
 * Which chat models closed the app while they loaded (Android). OGAI-E remembers it and keeps such a model off that
 * chip, or reads it from its file when memory ran out. Here is only what the app adds: its names for the chips, and
 * the crashes it wrote down itself before OGAI-E did.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { crashesOf, forgetCrashes, rememberCrash, type CrashCause } from '@ogai/react-native';
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';

const CHIPS: Partial<Record<InferenceBackend, CrashCause[]>> = {
  [INFERENCE_BACKENDS.OPENCL]: ['opencl', 'vulkan'],
  [INFERENCE_BACKENDS.HTP]: ['hexagon'],
};

/** What the app kept before: a load that never came back, and the models that crashed. */
const KEPT_BEFORE: { loading: string; crashed: string; on: CrashCause[] }[] = [
  { loading: 'offgrid.llm.gpuLoadInFlight', crashed: 'offgrid.llm.gpuCrashedModels', on: ['opencl', 'vulkan'] },
  { loading: 'offgrid.llm.npuLoadInFlight', crashed: 'offgrid.llm.npuCrashedModels', on: ['hexagon'] },
  { loading: 'offgrid.llm.copiedLoadInFlight', crashed: 'offgrid.llm.lowMemoryModels', on: ['copy'] },
];

async function kept<T>(key: string): Promise<T | null> {
  try {
    return JSON.parse((await AsyncStorage.getItem(key)) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Give OGAI-E what the app remembered. Only an app updated from an older version has any. */
async function handOver(): Promise<void> {
  for (const { loading, crashed, on } of KEPT_BEFORE) {
    const last = await kept<{ modelPath: string }>(loading);
    const models = new Set([...((await kept<string[]>(crashed)) ?? []), ...(last ? [last.modelPath] : [])]);
    for (const model of models) for (const cause of on) await rememberCrash(model, cause);
    await Promise.all([loading, crashed].map(key => AsyncStorage.removeItem(key).catch(() => undefined)));
  }
}
let handedOver: Promise<void> | undefined;
const ready = (): Promise<void> => (handedOver ??= handOver());

export async function crashedOnAccelerator(backend: InferenceBackend, modelPath: string): Promise<boolean> {
  await ready();
  const crashes = await crashesOf(modelPath);
  return !!CHIPS[backend]?.some(chip => crashes.includes(chip));
}

/** True when this model ran the phone out of memory as a copy, so it is read from its file. */
export async function startsInLowMemory(modelPath: string): Promise<boolean> {
  await ready();
  return (await crashesOf(modelPath)).includes('copy');
}

/** Give the chip another try. True when a model had crashed on it. */
export async function forgetAcceleratorCrashes(backend: InferenceBackend): Promise<boolean> {
  await ready();
  return forgetCrashes(CHIPS[backend] ?? []);
}
