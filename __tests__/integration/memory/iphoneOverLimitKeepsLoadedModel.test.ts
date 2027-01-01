/**
 * An iPhone refuses a GGUF chat model over its memory limit before it lets anything go.
 *
 * Real: activeModelService, the residency manager, the OGAI-E SDK's rules, llmService, the stores. Faked: llama.rn, the
 * disk and the RAM sensor.
 */
import { launchGeneration } from '../../harness/generationDevice';
import { GB } from '../../harness/nativeBoundary';

it('keeps the loaded model when the next one is over the limit', async () => {
  const device = await launchGeneration({
    engine: 'llama',
    modelFileSizeBytes: 2 * GB,
    ram: { platform: 'ios', totalBytes: 8 * GB, availBytes: 3 * GB },
    extraModels: [{ id: 'big', name: 'Big', engine: 'llama', fileSizeBytes: 7 * GB }],
  });
  const release = device.nativeContext()!.release;

  await expect(device.activeModelService.loadTextModel('big')).rejects.toThrow();

  expect(release).not.toHaveBeenCalled();
  expect(device.llmService.isModelLoaded()).toBe(true);
});
