/**
 * What an older version of the app remembered about models that closed it still counts after the update: OGAI-E is
 * given it once. The real SDK keeps it; the phone's files and AsyncStorage are the device boundary.
 */
import { installNativeBoundary } from '../../harness/nativeBoundary';

const MODEL = '/docs/models/k2-horizon-3.7b-q4_k_m.gguf';
const OTHER = '/docs/models/other.gguf';

/** The first start after the update, on a phone where the older version left these. */
async function updatedApp(left: Record<string, unknown>) {
  installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 8 * 1024 ** 3, availBytes: 4 * 1024 ** 3 } });
  const storage = require('@react-native-async-storage/async-storage');
  await storage.clear();
  for (const [key, value] of Object.entries(left)) await storage.setItem(key, JSON.stringify(value));
  return { storage, crashes: require('../../../src/services/loadCrashes') as typeof import('../../../src/services/loadCrashes') };
}

it('a model that crashed on the GPU stays off it after the update, until the person picks the GPU again', async () => {
  const { storage, crashes } = await updatedApp({ 'offgrid.llm.gpuCrashedModels': [MODEL] });
  expect(await crashes.crashedOnAccelerator('opencl', MODEL)).toBe(true);
  expect(await crashes.crashedOnAccelerator('htp', MODEL)).toBe(false);
  expect(await crashes.crashedOnAccelerator('opencl', OTHER)).toBe(false);
  expect(await storage.getItem('offgrid.llm.gpuCrashedModels')).toBeNull();

  expect(await crashes.forgetAcceleratorCrashes('opencl')).toBe(true);
  expect(await crashes.crashedOnAccelerator('opencl', MODEL)).toBe(false);
  expect(await crashes.forgetAcceleratorCrashes('opencl')).toBe(false);
});

it('a load the older version died in counts, on the NPU and as a copy in memory', async () => {
  const { crashes } = await updatedApp({
    'offgrid.llm.npuLoadInFlight': { modelPath: MODEL, launch: 'the launch that died' },
    'offgrid.llm.copiedLoadInFlight': { modelPath: OTHER, launch: 'the launch that died' },
  });
  expect(await crashes.crashedOnAccelerator('htp', MODEL)).toBe(true);
  expect(await crashes.startsInLowMemory(OTHER)).toBe(true);
  expect(await crashes.startsInLowMemory(MODEL)).toBe(false);
});
