/**
 * The prompt rewriter's words never block a picture the person's own words allow.
 *
 * Found in a Pro user's report (2026-12-20): "beautiful tall blonde", with Enhance prompts on, was
 * refused as sexual. The person's words pass the filter; the rewriter adds words of its own
 * ("sensual", "voluptuous") that do not. The picture is now drawn from the person's own words.
 *
 * Real imageGenerationService, real enhancement through a connected LM Studio model (only its XHR
 * stream is faked, device-shaped), real prompt filter. Faked: the diffusion module and the executorch
 * classifier, as in contentSafety.redflow.
 */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';
import { installRemoteModel, installRemoteStream } from '../../harness/remoteHarness';
import { createONNXImageModel } from '../../utils/factories';

const sse = (text: string) =>
  'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n' +
  `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n` +
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
  'data: [DONE]\n\n';

async function setup() {
  (globalThis as any).__nsfwClassifier = { nsfw: 0.02, classified: [], loadedFrom: [] };
  const boundary = installNativeBoundary({ ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB }, fs: true });
  boundary.fs!.seedFile(`${boundary.fs!.module.DocumentDirectoryPath}/nsfw_384_xnnpack_fp32.pte`, 23 * 1024 * 1024);
  await installRemoteModel({ name: 'LM Studio', caps: { supportsToolCalling: false, supportsThinking: false } });
  const { imageGenerationService } = require('../../../src/services/imageGenerationService');
  const { localDreamGeneratorService } = require('../../../src/services/localDreamGenerator');
  const { useAppStore, useChatStore } = require('../../../src/stores');
  boundary.fs!.seedFile('/models/sd/unet.mnn', 5 * 1024 * 1024);
  const model = createONNXImageModel({ id: 'sd', name: 'SD Test', modelPath: '/models/sd', backend: 'mnn' });
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd', generatedImages: [] });
  useAppStore.getState().updateSettings({ imageThreads: 4, imageUseOpenCL: false, enhanceImagePrompts: true, imageSteps: 8 });
  boundary.diffusion.module.getLoadedModelPath.mockResolvedValue(model.modelPath);
  await localDreamGeneratorService.loadModel(model.modelPath, 4, {});
  const conversationId = useChatStore.getState().createConversation('sd');
  return { boundary, imageGenerationService, conversationId };
}

afterEach(() => { delete (globalThis as any).__nsfwClassifier; });

it('draws from the person\'s own words when the rewrite adds a blocked word', async () => {
  const t = await setup();
  installRemoteStream(sse('a beautiful tall blonde woman, sensual, voluptuous figure, golden hour, 85mm portrait'));

  const result = await t.imageGenerationService.generateImage({ prompt: 'beautiful tall blonde', conversationId: t.conversationId });

  expect(t.imageGenerationService.getState().error).toBeNull();
  expect(result).not.toBeNull();
  expect(t.boundary.diffusion.calls.generateImage).toHaveLength(1);
  const sent = JSON.stringify(t.boundary.diffusion.calls.generateImage[0]);
  expect(sent).toContain('beautiful tall blonde');
  expect(sent).not.toMatch(/sensual|voluptuous/);
});

it('still uses a clean rewrite', async () => {
  const t = await setup();
  installRemoteStream(sse('a beautiful tall blonde woman in a summer dress, golden hour, 85mm portrait'));

  await t.imageGenerationService.generateImage({ prompt: 'beautiful tall blonde', conversationId: t.conversationId });

  expect(JSON.stringify(t.boundary.diffusion.calls.generateImage[0])).toContain('summer dress');
});
