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

async function hardwareChoices(engineDevices: object[], socModel?: string) {
  const h = await setupChatScreen({
    engine: 'llama',
    platform: 'android',
    deferInitialLoad: true,
    deviceHardware: 'qcom',
    socModel,
    modelFileName: 'Llama-3.2-1B-Instruct-Q4_0.gguf',
  });
  require('llama.rn').getBackendDevicesInfo.mockResolvedValue(engineDevices);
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

  it.each(['SM8450', 'SM8475'])('is not offered on a %s, whose GPU gives wrong answers', async chip => {
    const s = await hardwareChoices([ADRENO, CPU], chip);
    expect(s.queryByTestId('backend-opencl-button')).toBeNull();
  });

  it('is offered on a Snapdragon 8 Gen 2 (SM8550), whose GPU answers correctly', async () => {
    const s = await hardwareChoices([ADRENO, CPU], 'SM8550');
    expect(await s.findByTestId('backend-opencl-button')).toBeTruthy();
  });
});
