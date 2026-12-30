/**
 * Pictures on this phone go through OGAI-E's run(). Only the native engines under it are fake.
 *
 * A model someone downloaded with an earlier version is a folder of files. Each kind of folder draws from those same
 * files, on the engine and chip that fit this phone, with nothing downloaded again.
 */
import { GB, installNativeBoundary, type NativeBoundary } from '../../harness/nativeBoundary';
import { installNativeVideoEngine, type NativeVideoEngine } from '../../harness/nativeVideoEngine';
import { SAFETY_NEGATIVE_PROMPT } from '../../../src/services/contentSafety/promptFilter';

type Phone = { platform: 'ios' | 'android'; gb: number; hardware?: string; soc?: string; ios?: string };
const SNAPDRAGON: Phone = { platform: 'android', gb: 12, hardware: 'qcom', soc: 'SM8635' };
const MEDIATEK: Phone = { platform: 'android', gb: 12, hardware: 'mt6989', soc: 'MT6989' };
const BIG_IPHONE: Phone = { platform: 'ios', gb: 12, ios: '26.0' };
const FOLDER = '/image-models/mine';

let native: NativeBoundary;
let sdCpp: NativeVideoEngine;
let folder: string;

function onPhone({ platform, gb, hardware, soc, ios }: Phone) {
  native = installNativeBoundary({
    fs: true, llama: true,
    ram: { platform, totalBytes: gb * GB, availBytes: (gb / 2) * GB },
    deviceHardware: hardware, socModel: soc,
  });
  sdCpp = installNativeVideoEngine(native);
  if (ios) Object.defineProperty(require('react-native').Platform, 'Version', { configurable: true, value: ios });
  folder = `${native.fs!.DocumentDirectoryPath}${FOLDER}`;
  return require('../../../src/services/localDreamGenerator')
    .localDreamGeneratorService as typeof import('../../../src/services/localDreamGenerator').localDreamGeneratorService;
}
const onDisk = (...names: string[]) => names.forEach(name => native.fs!.seedFile(`${folder}/${name}`, 5 * 1024 * 1024));
const ask = { prompt: 'a red fox', negativePrompt: 'blur', steps: 4, guidanceScale: 7, width: 512, height: 512, seed: 7 };
/** What the picture's own details say about it, with the graphics chip switched on in Settings. */
const details = (picture: any, backend: string) =>
  (require('../../../src/services/imageGenerationHelpers') as typeof import('../../../src/services/imageGenerationHelpers')).buildImageGenMeta(
    { id: 'mine', name: 'Mine', modelPath: folder, backend: backend as any },
    { steps: 4, guidanceScale: 7, result: picture, useOpenCL: true },
  );

it.each([
  { what: 'an MNN model on a Snapdragon', on: SNAPDRAGON, files: ['unet.mnn', 'clip.mnn'], runtime: 'mnn', device: 'opencl', says: 'MNN (GPU)' },
  { what: 'an MNN model on another chip', on: MEDIATEK, files: ['unet.mnn', 'clip.mnn'], runtime: 'mnn', device: 'cpu', says: 'MNN (CPU)' },
  { what: "a Snapdragon NPU model three folders down", on: SNAPDRAGON, files: ['Name/output_512/qnn_models_8gen2/unet.bin'], runtime: 'qnn', device: 'hexagon', says: 'QNN (NPU)' },
  { what: 'a Core ML model on a big iPhone', on: BIG_IPHONE, files: ['Unet.mlmodelc/model.mil', 'TextEncoder.mlmodelc/model.mil'], runtime: 'coreml', device: 'metal', says: 'Core ML' },
  { what: 'a Core ML model on a 6 GB iPhone', on: { ...BIG_IPHONE, gb: 6 }, files: ['Unet.mlmodelc/model.mil'], runtime: 'coreml', device: 'ane', says: 'Core ML' },
])('$what draws from its files, on $device', async ({ on, files, runtime, device, says }) => {
  const pictures = onPhone(on);
  onDisk(...files);
  await pictures.loadModel(folder, 4);
  const steps: number[] = [];
  const picture = await pictures.generateImage(ask, ({ step }) => steps.push(step));

  expect(picture.ranOn).toMatchObject({ runtime, planned: { device }, fallback_from: [] });
  // Core ML never says which chip it used, so nobody claims one.
  expect(picture.ranOn!.device).toBe(runtime === 'coreml' ? 'unknown' : device);
  expect(details(picture, runtime)).toMatchObject({ gpuBackend: says, gpu: device !== 'cpu', engine: picture.ranOn });
  expect(picture).toMatchObject({ prompt: 'a red fox', width: 512, height: 512, steps: 4, seed: 7 });
  expect(await native.fs!.exists(picture.imagePath)).toBe(true);
  const [sent] = native.diffusion.calls.generateImage;
  expect(sent).toMatchObject({ steps: 4, guidanceScale: 7, seed: 7 });
  // The person's own negative words come first, and what keeps people clothed goes with every picture.
  expect(sent.negativePrompt).toBe(`blur, ${SAFETY_NEGATIVE_PROMPT}`);
});

it('someone who turned the graphics chip off gets the CPU', async () => {
  const pictures = onPhone(SNAPDRAGON);
  onDisk('unet.mnn');
  await new Promise(resolve => setTimeout(resolve, 0)); // The saved settings are read as the app opens.
  require('../../../src/stores').useAppStore.getState().updateSettings({ imageUseOpenCL: false });
  await pictures.loadModel(folder, 4);
  expect((await pictures.generateImage(ask)).ranOn).toMatchObject({ device: 'cpu', fallback_from: [] });
});

it('a graphics chip that fails costs time, not the picture, and is not tried again', async () => {
  const pictures = onPhone(SNAPDRAGON);
  onDisk('unet.mnn');
  const draw = native.diffusion.module.generateImage.getMockImplementation()!;
  native.diffusion.module.generateImage.mockImplementation(async (sent: { useOpenCL: boolean }) => {
    if (sent.useOpenCL) throw new Error('Server process died during generation.');
    return draw(sent);
  });
  await pictures.loadModel(folder, 4);
  const first = await pictures.generateImage(ask);
  expect(first.ranOn).toMatchObject({ device: 'cpu', fallback_from: [{ runtime: 'mnn', device: 'opencl' }] });
  expect(details(first, 'mnn')).toMatchObject({ gpu: false, gpuBackend: 'MNN (CPU)', engine: { device: 'cpu', planned: { device: 'opencl' } } });
  await pictures.generateImage(ask);
  expect(native.diffusion.module.generateImage.mock.calls.map(([sent]) => sent.useOpenCL)).toEqual([true, false, false]);
});

// Hexagon v68, v69, v73, v75, v79 and v81. The NPU's files run nowhere else: only another model can draw then.
it.each(['SM8350', 'SM8450', 'SM8550', 'SM8650', 'SM8750', 'SM8850'])('when the NPU of a %s will not start, it says so and an MNN model still draws', async soc => {
  const pictures = onPhone({ ...SNAPDRAGON, soc });
  onDisk('unet.bin');
  native.fs!.seedFile(`${folder}-mnn/unet.mnn`, 5 * 1024 * 1024);
  native.diffusion.module.loadModel.mockRejectedValueOnce(new Error('The picture engine did not start.'));
  await expect(pictures.loadModel(folder, 4)).rejects.toThrow('The picture engine did not start.');
  expect(await pictures.isModelLoaded()).toBe(false);

  await pictures.loadModel(`${folder}-mnn`, 4);
  expect((await pictures.generateImage(ask)).ranOn).toMatchObject({ runtime: 'mnn', fallback_from: [] });
});

it('previews and steps arrive while it draws, and Stop ends it', async () => {
  const pictures = onPhone(SNAPDRAGON);
  onDisk('unet.mnn');
  await pictures.loadModel(folder, 4);
  native.diffusion.holdNextGeneration();
  const previews: string[] = [];
  const steps: string[] = [];
  const drawing = pictures.generateImage(
    ask,
    ({ step, totalSteps }) => steps.push(`${step}/${totalSteps}`),
    ({ previewPath }) => previews.push(previewPath),
  );
  const ended = drawing.then(() => 'drawn', error => error.code);
  while (!native.diffusion.generationHeld()) await new Promise(resolve => setTimeout(resolve, 0));
  native.litertEvents.emit('OgaiPictureProgress', { step: 2, totalSteps: 4, progress: 0.5, previewPath: '/cache/preview.png' });
  expect(steps).toEqual(['2/4']);
  expect(previews).toEqual(['/cache/preview.png']);
  expect(pictures.isGenerating()).toBe(true);

  await pictures.cancelGeneration();
  expect(await ended).toBe('stopped');
  expect(native.diffusion.cancelCount()).toBe(1);
  expect(pictures.isGenerating()).toBe(false);
});

it('a model whose main file is gone says so, before any engine starts', async () => {
  const pictures = onPhone(SNAPDRAGON);
  onDisk('clip.mnn');
  await expect(pictures.loadModel(folder, 4)).rejects.toThrow('incomplete');
  expect(native.diffusion.module.loadModel).not.toHaveBeenCalled();
});

it('unloading gives the engine its memory back', async () => {
  const pictures = onPhone(SNAPDRAGON);
  onDisk('unet.mnn');
  await pictures.loadModel(folder, 4);
  expect(await pictures.getLoadedModelPath()).toBe(folder);
  expect(await pictures.unloadModel()).toBe(true);
  expect(native.diffusion.module.unloadModel).toHaveBeenCalled();
  expect(await pictures.isModelLoaded()).toBe(false);
  expect(await pictures.getLoadedModelPath()).toBeNull();
});

it('lists the pictures on the disk and removes only one of its own', async () => {
  const pictures = onPhone(BIG_IPHONE);
  const made = `${native.fs!.DocumentDirectoryPath}/generated_images`;
  native.fs!.seedFile(`${made}/one.png`, 10);
  native.fs!.seedFile(`${made}/two.webp`, 10);
  expect((await pictures.getGeneratedImages()).map(({ id, imagePath }) => [id, imagePath])).toEqual([['one', `${made}/one.png`]]);

  expect(await pictures.deleteGeneratedImage('one', `${made}/two.webp`)).toBe(false);
  expect(await pictures.deleteGeneratedImage('../one')).toBe(false);
  expect(await native.fs!.exists(`${made}/one.png`)).toBe(true);
  expect(await pictures.deleteGeneratedImage('one', `${made}/one.png`)).toBe(true);
  expect(await native.fs!.exists(`${made}/one.png`)).toBe(false);
  expect(sdCpp.images).toEqual([]);
});
