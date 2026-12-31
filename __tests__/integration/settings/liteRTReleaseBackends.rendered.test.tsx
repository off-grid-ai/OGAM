import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';
import { createDownloadedModel } from '../../utils/factories';

it('uses GPU at the native boundary when an older build saved NPU', async () => {
  const boundary = installNativeBoundary();
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel('/models/gemma.litertlm', 'npu');
  expect(boundary.litert.calls.loadModel).toEqual([
    ['/models/gemma.litertlm', 'gpu', false, false, 4096],
  ]);
});

const TENSOR_G5_FILE = '/models/gemma-4-E2B-it_Google_Tensor_G5.litertlm';
const PIXEL_10_TPU = { supported: true, soc: 'Tensor G5', tensorGeneration: 5, reason: null };

it('loads a Tensor G5 build on the TPU of a phone with a Tensor G5 TPU, whatever the saved backend', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu');
  expect(boundary.litert.calls.loadModel).toEqual([[TENSOR_G5_FILE, 'npu', false, false, 4096]]);
});

it('says the NPU did not start, naming no vendor, when an NPU-only build fails to load there', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  boundary.litert.module.loadModel.mockRejectedValueOnce(new Error('dispatch library failed to open'));
  const { liteRTService } = require('../../../src/services/litert');
  await expect(liteRTService.loadModel(TENSOR_G5_FILE, 'gpu'))
    .rejects.toThrow(/^The NPU did not start, and this model runs only there\. Pick another model\.$/);
});

it('loads an imported copy of the not-offered Pixel 10 build on the NPU with its 4096-token cache', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const file = '/storage/emulated/0/Download/Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm';
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel(file, 'cpu');
  expect(boundary.litert.calls.loadModel).toEqual([[file, 'npu', false, false, 4096]]);
});

it('keeps a portable LiteRT file off the NPU even on a phone with a Tensor TPU', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel('/models/gemma-4-E2B-it.litertlm', 'npu');
  expect(boundary.litert.calls.loadModel).toEqual([['/models/gemma-4-E2B-it.litertlm', 'gpu', false, false, 4096]]);
});

it('refuses a Tensor G5 build before native when the phone has no usable Tensor G5 NPU: no CPU or GPU can run it', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue({ supported: false, soc: 'Tensor G5', tensorGeneration: 5, reason: 'previous_npu_load_crashed' });
  const { liteRTService } = require('../../../src/services/litert');
  await expect(liteRTService.loadModel(TENSOR_G5_FILE, 'cpu')).rejects.toThrow("This model runs only on an NPU this phone can't use. Pick another model.");
  expect(boundary.litert.calls.loadModel).toEqual([]);
});

it('says the NPU driver is too old, with both versions, when a Pixel 10 cannot run its own build', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue({ supported: false, soc: 'Tensor G5', tensorGeneration: 5, reason: 'npu_driver_too_old', driver: '0.14.0' });
  const { liteRTService } = require('../../../src/services/litert');
  await expect(liteRTService.loadModel(TENSOR_G5_FILE, 'cpu')).rejects
    .toThrow("This model runs only on the NPU. This phone's NPU driver is too old (0.14.0, needs 0.18). A system update brings the new one.");
  // A file for another chip: a new driver would not help it.
  await expect(liteRTService.loadModel('/models/Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G3.litertlm', 'cpu')).rejects.toThrow("This model runs only on an NPU this phone can't use. Pick another model.");
  expect(boundary.litert.calls.loadModel).toEqual([]);
});

it('refuses a Tensor G5 build on a Pixel 8 (Tensor G3) before native', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue({ supported: true, soc: 'Tensor G3', tensorGeneration: 3, reason: null });
  const { liteRTService } = require('../../../src/services/litert');
  await expect(liteRTService.loadModel(TENSOR_G5_FILE, 'gpu')).rejects.toThrow(/runs only on an NPU this phone can't use/);
  expect(boundary.litert.calls.loadModel).toEqual([]);
});

it('says only "this model can\'t read pictures" for a LiteRT model that never had vision', async () => {
  const boundary = installNativeBoundary();
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel('/models/text-only.litertlm', 'cpu', { supportsVision: false });
  await expect(liteRTService.generateRaw('what is this?', { imageUris: ['file:///pic.png'] }))
    .rejects.toThrow("This model can't read pictures. Remove the picture to send.");
  expect(boundary.litert.calls.sent.flatMap(([, images]) => images)).toEqual([]);
});

it('adopts the media the native engine came up with when a TPU load drops to text-only', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  boundary.litert.module.loadModel.mockResolvedValueOnce({ backend: 'npu', maxNumTokens: 4096, vision: false, audio: false });
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu', { supportsVision: true, supportsAudio: true });
  expect(liteRTService.getActiveBackend()).toBe('npu');
  expect(liteRTService.loadedTextOnly(TENSOR_G5_FILE)).toBe(true);
  expect(liteRTService.supportsAudio()).toBe(false);
});

it('refuses an image for a vision model whose TPU engine came up text-only, before any generation path', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  boundary.litert.module.loadModel.mockResolvedValueOnce({ backend: 'npu', maxNumTokens: 4096, vision: false, audio: false });
  const { liteRTService } = require('../../../src/services/litert');
  const { localModelAcceptsImages, activeLocalTextCapabilities } = require('../../../src/services/engines');
  const model = createDownloadedModel({ id: 'g5', engine: 'litert', filePath: TENSOR_G5_FILE, fileName: 'gemma-4-E2B-it_Google_Tensor_G5.litertlm', liteRTVision: true });
  expect(localModelAcceptsImages(model)).toBe(true); // not loaded yet: the model's own flag decides
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu', { supportsVision: true });
  expect(localModelAcceptsImages(model)).toBe(false);
  expect(activeLocalTextCapabilities(model).vision).toBe(false);
  await liteRTService.unloadModel();
  expect(localModelAcceptsImages(model)).toBe(true);
});

it('refuses an image at the engine when the TPU load came up text-only, on the first turn after a lazy load', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  boundary.litert.module.loadModel.mockResolvedValueOnce({ backend: 'npu', maxNumTokens: 4096, vision: false, audio: false });
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu', { supportsVision: true, supportsAudio: true });
  // The tool loop's entry point (generateRaw) and the plain path (sendMessage) both refuse.
  await expect(liteRTService.generateRaw('what is this?', { imageUris: ['file:///pic.png'] }))
    .rejects.toThrow(/This model can't read pictures on this phone's chip/);
  const onError = jest.fn();
  await liteRTService.sendMessage('what is this?', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete: jest.fn(), onError }, { imageUris: ['file:///pic.png'] });
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/can't read pictures on this phone's chip/) }));
  expect(boundary.litert.calls.sent.flatMap(([, images]) => images)).toEqual([]);
  // Audio on an engine that came up without it would reach the model as empty text: refused too.
  await expect(liteRTService.generateRaw('', { audioUris: ['file:///note.wav'] }))
    .rejects.toThrow(/This model can't hear audio on this phone's chip/);
  expect(boundary.litert.calls.sent.flatMap(([, , audio]) => audio)).toEqual([]);
});

it('says "on this phone\'s chip" for audio when an NPU load drops it right after an audio model, with no unload between', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const { liteRTService } = require('../../../src/services/litert');
  boundary.litert.module.loadModel.mockResolvedValueOnce({ backend: 'gpu', maxNumTokens: 4096, vision: true, audio: true });
  await liteRTService.loadModel('/models/gemma-4-E2B-it.litertlm', 'gpu', { supportsVision: true, supportsAudio: true });
  expect(liteRTService.supportsAudio()).toBe(true);
  boundary.litert.module.loadModel.mockResolvedValueOnce({ backend: 'npu', maxNumTokens: 4096, vision: false, audio: false });
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu', { supportsVision: true, supportsAudio: true });
  await expect(liteRTService.generateRaw('', { audioUris: ['file:///note.wav'] }))
    .rejects.toThrow(/This model can't hear audio on this phone's chip/);
});

it('reports a spent TPU context as context-full, so the chat compacts and retries instead of failing', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const { liteRTService } = require('../../../src/services/litert');
  const { contextCompactionService } = require('../../../src/services/contextCompaction');
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu');
  // LiteRT-LM's TPU executor refuses a prefill that would pass the context compiled into the model.
  boundary.litert.scriptError('Prefill length (128) plus current step (3990) exceeds max sequence length (4096).');
  const onError = jest.fn();
  await liteRTService.sendMessage('hi', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete: jest.fn(), onError });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(contextCompactionService.isContextFullError(onError.mock.calls[0][0])).toBe(true);
});

it('rebuilds the native conversation from the compacted history when the chat retries a full context', async () => {
  const boundary = installNativeBoundary();
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10_TPU);
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel(TENSOR_G5_FILE, 'gpu');
  const history = [
    { role: 'user', content: 'first question' }, { role: 'assistant', content: 'first answer' },
    { role: 'user', content: 'second question' }, { role: 'assistant', content: 'second answer' },
  ];
  await liteRTService.prepareConversation('chat-1', 'sys', { history });
  boundary.litert.scriptError('Status Code: 3. Message: Prefill length (128) plus current step (3990) exceeds max sequence length (4096).');
  await liteRTService.sendMessage('third question', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete: jest.fn(), onError: jest.fn() });
  await new Promise(resolve => setTimeout(resolve, 0));
  // The native conversation still holds the refused turn, so the retry must not reuse it.
  const compacted = [{ role: 'user', content: 'Summary: two questions answered.' }, { role: 'assistant', content: 'Noted.' }];
  await liteRTService.prepareConversation('chat-1', 'sys', { history: compacted });
  await liteRTService.sendMessage('third question', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete: jest.fn(), onError: jest.fn() });
  const historyJson = boundary.litert.calls.resetConversation.at(-1)?.[5];
  expect(historyJson).toBe(JSON.stringify(compacted));
});

it('offers only CPU and GPU in Model Settings (the chat sheet opens it) even with a saved NPU preference', async () => {
  installNativeBoundary();
  const React = require('react');
  const { render, fireEvent } = requireRTL();
  const { useAppStore } = require('../../../src/stores');
  await useAppStore.persist.rehydrate();
  const { ModelSettingsScreen } = require('../../../src/screens/ModelSettingsScreen');
  const model = createDownloadedModel({ id: 'gemma-litert', engine: 'litert', filePath: '/models/gemma.litertlm' });
  useAppStore.getState().setDownloadedModels([model]);
  useAppStore.getState().setActiveModelId(model.id);
  useAppStore.getState().updateSettings({ liteRTBackend: 'npu' });
  // The chat's settings sheet no longer copies the settings: its "Model settings" row opens this screen.
  const settings = render(React.createElement(ModelSettingsScreen));
  // Acceleration is a General control.
  fireEvent.press(settings.getByTestId('model-settings-tab-general'));
  expect(settings.queryByText('NPU (Beta)')).toBeNull();
  expect(settings.getByText(/Faster answers on most phones/)).toBeTruthy();
  fireEvent.press(settings.getByText('CPU'));
  expect(useAppStore.getState().settings.liteRTBackend).toBe('cpu');
  expect(settings.queryByText('NPU (Beta)')).toBeNull();
  fireEvent.press(settings.getByText('GPU'));
  expect(useAppStore.getState().settings.liteRTBackend).toBe('gpu');
  expect(useAppStore.getState().loadedTextModelId).toBeNull();
  settings.unmount();
});
