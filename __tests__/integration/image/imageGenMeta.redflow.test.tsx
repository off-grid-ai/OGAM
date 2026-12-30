/**
 * RED-FLOW (UI integration) — Q1 + Q7: the image size / guidance the user set is not what gets used.
 *
 * Flow: with an image model already resident, the user generates an image. The REAL
 * imageGenerationService runs; the ONLY thing faked is the native diffusion module (via the harness),
 * whose generateImage ECHOES the width/height it was handed (native renders at the requested size). We
 * then render the REAL ChatMessage the service wrote into the REAL chatStore and read the generation
 * details the user sees.
 *
 * Q1 (GUARD, green) — 128 is NOT a supported image size; the pipeline correctly floors to the sweet spot
 *      (256), and the details line shows "256x256". Locks that intended behavior. (Confirmed with the
 *      product owner: stop at 256.)
 * Q7 — invalid persisted guidance falls back through the shared model-family policy.
 *
 * The model is pre-loaded on the fake so _ensureImageModelLoaded's already-loaded fast-path is taken.
 * (NOTE: entry is at the imageGenerationService layer + real ChatMessage meta render. A full ChatScreen
 * force-mode + send gesture entry is deferred — that flow is fragile in jest via the quick-settings popover;
 * see UI_BEHAVIORAL_CONVERSION_STATUS.md.)
 */
import { installNativeBoundary, GB, requireRTL } from '../../harness/nativeBoundary';
import { createONNXImageModel } from '../../utils/factories';
import { SD_MNN_PACKAGE_FILES } from '../../harness/imageModelPackage';

async function generateWithSettings(settings: Record<string, unknown>) {
  const boundary = installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });

  const React = require('react');
  const { render, fireEvent } = requireRTL();
  const { imageGenerationService } = require('../../../src/services/imageGenerationService');
  const { localDreamGeneratorService } = require('../../../src/services/localDreamGenerator');
  const { useAppStore, useChatStore } = require('../../../src/stores');
  const { ChatMessage } = require('../../../src/components/ChatMessage');


  for (const name of SD_MNN_PACKAGE_FILES) boundary.fs!.seedFile(`/models/sd/${name}`, 1024 * 1024);
  const model = createONNXImageModel({ id: 'sd', name: 'SD Test', modelPath: '/models/sd', backend: 'mnn' });
  await useAppStore.persist.rehydrate(); // The saved settings load first, as when the app opens.
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd' });
  useAppStore.getState().updateSettings({
    imageThreads: 4, imageUseOpenCL: false, enhanceImagePrompts: false, imageSteps: 8, ...settings,
  });

  boundary.diffusion.module.getLoadedModelPath.mockResolvedValue(model.modelPath);
  await localDreamGeneratorService.loadModel(model.modelPath, 4, {});

  const conversationId = useChatStore.getState().createConversation('sd');
  await imageGenerationService.generateImage({ prompt: 'a cat', conversationId });

  const messages = useChatStore.getState().getConversationMessages(conversationId);
  const assistant = [...messages].reverse().find((m: { role: string }) => m.role === 'assistant');
  const view = render(React.createElement(ChatMessage, { message: assistant, showGenerationDetails: true }));
  fireEvent.press(view.getByTestId('generation-details-toggle'));
  return view;
}

describe('image gen meta — UI red-flow (the size/guidance you set is what runs)', () => {
  it('Q1 (guard): an unsupported 128 size correctly floors to 256x256', async () => {
    const view = await generateWithSettings({ imageWidth: 128, imageHeight: 128 });
    // 128 is not supported; the pipeline floors to the 256 sweet spot and the details show it. Correct.
    expect(view.queryByText(/256x256/)).not.toBeNull();
    expect(view.queryByText(/128x128/)).toBeNull();
  });

  it('Q7: with stale guidance the generation uses the shared model-family default', async () => {
    const view = await generateWithSettings({ imageGuidanceScale: 0, imageWidth: 256, imageHeight: 256 });
    expect(view.queryByText(/cfg 7/)).not.toBeNull();
    expect(view.queryByText(/cfg 2/)).toBeNull();
  });
});
