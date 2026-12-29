/**
 * The GPU is a hardware choice for chat only where the engine found one, and where it answers correctly.
 *
 * Device ground truth: on a Galaxy A36 (SM6475) and A52s (SM7325) the app offered the GPU, but their chips have
 * no i8mm, so llama.rn loads a library without OpenCL and every reply ran on the CPU (Firebase Test Lab,
 * 26 Dec 2026). On a OnePlus 10T (SM8475) and Galaxy S22 Ultra (SM8450) the GPU ran and gave garbled replies. The engine's own device list is the fake here; everything above it is real.
 */
import { setupChatScreen } from '../../harness/chatHarness';

const CPU = { deviceName: 'CPU', type: 'cpu' };
const ADRENO = { deviceName: 'GPUOpenCL', type: 'gpu' };
const vulkan = (description?: string) => ({ deviceName: 'Vulkan0', type: 'igpu', description });
const XCLIPSE = 'Samsung Xclipse 940';

async function hardwareChoices(engineDevices: { deviceName: string; type: string; description?: string }[], socModel?: string, deviceHardware = 'qcom') {
  const h = await setupChatScreen({
    engine: 'llama',
    platform: 'android',
    deferInitialLoad: true,
    deviceHardware,
    socModel,
    engineDevices,
    modelFileName: 'Llama-3.2-1B-Instruct-Q4_0.gguf',
  });
  const { BackendSelector } = require('../../../src/components/settings/textGenAdvancedSections');
  const s = h.rtl.render(h.React.createElement(BackendSelector, {}));
  await h.rtl.act(async () => { await new Promise(resolve => setImmediate(resolve)); });
  return s;
}

describe('Text model hardware: the GPU only where the engine has one', () => {
  it('is not offered on a Snapdragon whose engine library has no GPU', async () => {
    const s = await hardwareChoices([CPU]);
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });

  it('is offered on a Snapdragon whose engine found its Adreno GPU', async () => {
    const s = await hardwareChoices([ADRENO, CPU]);
    expect(await s.findByTestId('backend-opencl-button')).toBeTruthy();
  });

  // Test Lab, 26 Dec 2026: on a Galaxy A52s (642L) the GPU driver crashed the app while it built the engine's
  // programs; on a Galaxy S21 Ultra (660) it failed to build them. Names as the engine listed them there.
  it.each(['642L', '660'])('is not offered on an Adreno %s, whose driver cannot build the engine', async model => {
    const s = await hardwareChoices([{ ...ADRENO, description: `QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) ${model}` }, CPU]);
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });

  it('is not offered on a Snapdragon 7 Gen 1 (Adreno 644), whose GPU an older engine lists without its name', async () => {
    const s = await hardwareChoices([ADRENO, CPU], 'SM7450-AB');
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });

  it.each(['735', '750', '830'])('is offered on an Adreno %s', async model => {
    const s = await hardwareChoices([{ ...ADRENO, description: `QUALCOMM Adreno(TM), OpenCL 3.0 Adreno(TM) ${model}` }, CPU]);
    expect(await s.findByTestId('backend-opencl-button')).toBeTruthy();
  });

  it.each(['SM8450', 'SM8475'])('is not offered on a %s, whose GPU gives wrong answers', async chip => {
    const s = await hardwareChoices([ADRENO, CPU], chip);
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });

  it('is offered on a Snapdragon 8 Gen 2 (SM8550), whose GPU answers correctly', async () => {
    const s = await hardwareChoices([ADRENO, CPU], 'SM8550');
    expect(await s.findByTestId('backend-opencl-button')).toBeTruthy();
  });

  it('is offered on a Galaxy S24 with an Exynos chip, whose GPU answers correctly through Vulkan', async () => {
    const s = await hardwareChoices([vulkan(XCLIPSE), CPU], 's5e9945', 's5e9945');
    expect(await s.findByTestId('backend-opencl-button')).toBeTruthy();
  });

  // Test Lab, 26 Dec 2026: a Pixel 10's GPU wrote "The capital of France is88888888", with no error.
  it.each(['PowerVR D-Series DXT-48-1536', 'A GPU nobody has checked', undefined])(
    'is not offered through Vulkan on a GPU that is not known to answer correctly (%s)', async name => {
      const s = await hardwareChoices([vulkan(name), CPU], 'Tensor G5', 'frankel');
      expect(s.queryByTestId('backend-opencl-button')).toBeNull();
    });

  it.each(['SM8635', undefined])('is not offered through Vulkan on a Snapdragon (%s)', async chip => {
    const s = await hardwareChoices([vulkan(XCLIPSE), CPU], chip);
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });
});
