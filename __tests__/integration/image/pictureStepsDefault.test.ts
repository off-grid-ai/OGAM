/**
 * Every picture on a native engine (MNN, QNN, Core ML) took 50 steps unless the person moved the slider: the most the
 * slider offers, saved with everyone's settings. The models' authors ask for 25 to 30, so a picture on an older
 * phone's CPU took 15 minutes where about 8 would do (OnePlus 10T, Test Lab, 29 Dec 2026).
 *
 * The real store, handler and image service run here; only the native engine and the disk are faked.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { installNativeBoundary } from '../../harness/nativeBoundary';
import { createONNXImageModel } from '../../utils/factories';
import { SD_MNN_PACKAGE_FILES } from '../../harness/imageModelPackage';

const STORE = 'local-llm-app-storage';

/** Open the app on these saved settings (none: a new install), draw once, and give back the steps the engine got. */
async function stepsDrawnWith(saved: Record<string, unknown> | null, pick?: number): Promise<number> {
  const boundary = installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * 1024 ** 3, availBytes: 8 * 1024 ** 3 } });
  const { handleImageGenerationFn } = require('../../../src/screens/ChatScreen/useChatGenerationActions');
  const { useAppStore } = require('../../../src/stores');
  if (saved) await AsyncStorage.setItem(STORE, JSON.stringify({ state: { settings: saved }, version: 0 }));
  await useAppStore.persist.rehydrate();
  if (pick) useAppStore.getState().updateSettings({ imageSteps: pick });

  const model = createONNXImageModel({ id: 'sd15', name: 'SD 1.5', modelPath: '/models/sd15', backend: 'mnn' });
  for (const name of SD_MNN_PACKAGE_FILES) boundary.fs!.seedFile(`/models/sd15/${name}`, 1024 * 1024);
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: model.id });
  useAppStore.getState().updateSettings({ enhanceImagePrompts: false });
  await handleImageGenerationFn({
    activeImageModel: model,
    settings: useAppStore.getState().settings,
    imageGenState: { error: null },
    setAlertState: () => {},
    addMessage: () => ({}),
  } as never, { prompt: 'a red bicycle', conversationId: 'c1', skipUserMessage: true });
  expect(boundary.diffusion.calls.generateImage).toHaveLength(1);
  return Number(boundary.diffusion.calls.generateImage[0].steps);
}

afterEach(() => AsyncStorage.removeItem(STORE));

it('a new install draws with the steps the model is made for', async () => {
  expect(await stepsDrawnWith(null)).toBe(28);
});

it('an update keeps a saved 50: 28 is only recommended (pictureStepsNote.rendered.test)', async () => {
  expect(await stepsDrawnWith({ imageSteps: 50 })).toBe(50);
});

it('an update keeps a number the person picked', async () => {
  expect(await stepsDrawnWith({ imageSteps: 35 })).toBe(35);
});

it('50 picked after the update stays, also after the app is opened again', async () => {
  expect(await stepsDrawnWith({ imageSteps: 50 }, 50)).toBe(50);
  expect(await stepsDrawnWith({ imageSteps: 50, imageStepsChecked: true })).toBe(50);
});
