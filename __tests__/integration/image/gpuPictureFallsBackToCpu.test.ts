/**
 * A picture on a Snapdragon's graphics chip never costs the person their picture.
 *
 * 0.0.136 drew MNN pictures on the CPU; the next version asks for the graphics chip. That needs more memory
 * (measured: 3.0x the files, against 2.5x on the CPU) and older chips are unproven. So the chip draws only
 * when it has room, and a picture it fails is drawn again on the CPU.
 *
 * Real imageGenerationService, model loading and memory rules. Faked: the phone (its memory, its chip and the
 * native picture engine).
 */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';
import { createDownloadedModel, createONNXImageModel } from '../../utils/factories';

const MB = 1024 * 1024;

async function setup(availBytes: number) {
  (globalThis as any).__nsfwClassifier = { nsfw: 0.02, classified: [], loadedFrom: [] };
  const boundary = installNativeBoundary({ ram: { platform: 'android', totalBytes: 8 * GB, availBytes }, fs: true, llama: true, deviceHardware: 'qcom' });
  boundary.fs!.seedFile(`${boundary.fs!.module.DocumentDirectoryPath}/nsfw_384_xnnpack_fp32.pte`, 23 * MB);
  // The model's files, so a fresh engine can open it again.
  for (const [name, size] of [['clip_v2.mnn', 147192], ['clip_v2.mnn.weight', 156158976], ['unet.mnn', 1107376], ['unet.mnn.weight', 908377536], ['vae_decoder.mnn', 153688], ['vae_decoder.mnn.weight', 98963772], ['vae_encoder.mnn', 121904], ['vae_encoder.mnn.weight', 68317120], ['pos_emb.bin', 236544], ['token_emb.bin', 75890688], ['tokenizer.json', 3642034]] as const) boundary.fs!.seedFile(`/models/sd/${name}`, size);
  const { imageGenerationService } = require('../../../src/services/imageGenerationService');
  const { localDreamGeneratorService } = require('../../../src/services/localDreamGenerator');
  const { useAppStore } = require('../../../src/stores');
  const model = createONNXImageModel({ id: 'sd', name: 'SD Test', modelPath: '/models/sd', backend: 'mnn', size: 1255 * MB });
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd', generatedImages: [] });
  useAppStore.getState().updateSettings({ imageThreads: 4, imageUseOpenCL: true, enhanceImagePrompts: false, imageSteps: 8 });
  boundary.diffusion.module.getLoadedModelPath.mockResolvedValue(model.modelPath);
  await localDreamGeneratorService.loadModel(model.modelPath, 4, {});
  const draw = (prompt = 'a red bicycle') => imageGenerationService.generateImage({ prompt });
  const asked = () => boundary.diffusion.calls.generateImage.map((call: any) => call.useOpenCL);
  return { boundary, imageGenerationService, draw, asked };
}

/** The graphics chip gives up before a picture exists, as the engine reports it; the CPU works. */
function breakGpu(boundary: Awaited<ReturnType<typeof setup>>['boundary']) {
  const real = boundary.diffusion.module.generateImage.getMockImplementation()!;
  boundary.diffusion.module.generateImage.mockImplementation(async (params: any) => {
    const result = await real(params);
    if (params.useOpenCL) throw new Error('Server closed the connection');
    return result;
  });
}

afterEach(() => { delete (globalThis as any).__nsfwClassifier; });

it('the graphics chip draws when it has room', async () => {
  const t = await setup(6 * GB);
  expect(await t.draw()).not.toBeNull();
  expect(t.asked()).toEqual([true]);
});

it('the CPU draws when the graphics chip has no room', async () => {
  // Enough for the CPU (3.1 GB and 1 GB kept free), not for the graphics chip (3.7 GB and 1 GB).
  const t = await setup(4.4 * GB);
  expect(await t.draw()).not.toBeNull();
  expect(t.asked()).toEqual([false]);
});

/** A chat between two pictures: the chat model is loaded beside the picture model that drew the first one. */
async function chatInBetween(boundary: Awaited<ReturnType<typeof setup>>['boundary']) {
  boundary.fs!.seedFile('/docs/models/chat.gguf', 500 * MB);
  const { useAppStore } = require('../../../src/stores');
  const { activeModelService } = require('../../../src/services/activeModelService');
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  useAppStore.setState({ downloadedModels: [createDownloadedModel({ id: 'chat', filePath: '/docs/models/chat.gguf', fileName: 'chat.gguf', fileSize: 500 * MB, engine: 'llama' })] });
  await activeModelService.loadTextModel('chat');
  expect(modelResidencyManager.isResident('text')).toBe(true);
  return () => modelResidencyManager.isResident('text');
}

it('after a chat, the chat model makes way and the graphics chip draws the next picture too', async () => {
  // The room the Nord 5 had with both in memory: enough for the CPU, not for the graphics chip.
  const t = await setup(4.4 * GB);
  const chatIsLoaded = await chatInBetween(t.boundary);
  expect(await t.draw()).not.toBeNull();
  expect(t.asked()).toEqual([true]);
  expect(chatIsLoaded()).toBe(false);
});

it('with room for both, the chat model stays loaded', async () => {
  const t = await setup(7 * GB);
  const chatIsLoaded = await chatInBetween(t.boundary);
  expect(await t.draw()).not.toBeNull();
  expect(t.asked()).toEqual([true]);
  expect(chatIsLoaded()).toBe(true);
});

it('a picture the graphics chip fails is drawn on the CPU, with no error, and so is the next one', async () => {
  const t = await setup(6 * GB);
  breakGpu(t.boundary);
  expect(await t.draw()).not.toBeNull();
  expect(t.asked()).toEqual([true, false]);
  expect(t.imageGenerationService.getState().error).toBeNull();
  // A fresh engine drew it: the one that failed was closed first.
  expect(t.boundary.diffusion.module.unloadModel).toHaveBeenCalled();

  expect(await t.draw('a blue bicycle')).not.toBeNull();
  expect(t.asked()).toEqual([true, false, false]);
});

it('the picture in the chat says it was planned for the graphics chip and the CPU drew it', async () => {
  const t = await setup(6 * GB);
  breakGpu(t.boundary);
  const { useChatStore } = require('../../../src/stores');
  const conversationId = useChatStore.getState().createConversation('sd');
  await t.imageGenerationService.generateImage({ prompt: 'a red bicycle', conversationId });
  const messages = useChatStore.getState().conversations.find((c: any) => c.id === conversationId).messages;
  const meta = messages[messages.length - 1].generationMeta;
  expect(meta.gpuBackend).toBe('MNN (CPU)');
  expect(meta.engine).toMatchObject({ device: 'cpu', fallback_from: [{ device: 'opencl' }] });
});

it('a picture both fail says so once', async () => {
  const t = await setup(6 * GB);
  t.boundary.diffusion.module.generateImage.mockImplementation(async (params: any) => {
    t.boundary.diffusion.calls.generateImage.push(params);
    throw new Error('Server closed the connection');
  });
  expect(await t.draw()).toBeNull();
  expect(t.asked()).toEqual([true, false]);
  expect(t.imageGenerationService.getState().error).toMatch(/Server closed/);
});
