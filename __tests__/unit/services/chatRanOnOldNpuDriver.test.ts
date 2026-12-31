/** A Pixel 10 whose NPU driver is too old answers on the CPU, and every reply says the NPU was passed over and why. */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';

/** What OGAI-E says of a reply on the CPU, where the person wanted it. */
const onCpu = { runtime: 'llama.cpp' as const, device: 'cpu' as const, planned: { runtime: 'llama.cpp' as const, device: 'cpu' as const }, fallback_from: [] };

async function onPixel10(npu: { supported: boolean; reason: string | null; driver: string | null }) {
  const boundary = installNativeBoundary({ ram: { platform: 'android', totalBytes: 16 * GB, availBytes: 8 * GB }, socModel: 'Tensor G5' });
  boundary.litert.module.getNpuSupport.mockResolvedValue({ vendor: 'google-tensor', soc: 'Tensor G5', tensorGeneration: 5, ...npu });
  const engine = require('../../../src/services/ogaiEngine') as typeof import('../../../src/services/ogaiEngine');
  await engine.loadPhoneFacts();
  return engine.chatRanOn;
}

it('names the NPU and both driver versions on a CPU reply', async () => {
  const chatRanOn = await onPixel10({ supported: false, reason: 'npu_driver_too_old', driver: '0.14.0' });
  expect(chatRanOn(onCpu)).toMatchObject({
    runtime: 'llama.cpp', device: 'cpu',
    fallback_from: [{ runtime: 'litert-lm', device: 'tensor-tpu', reason: "This phone's NPU driver is too old (0.14.0, needs 0.18). A system update brings the new one." }],
  });
});

it('says nothing about the NPU when its driver is new enough', async () => {
  const chatRanOn = await onPixel10({ supported: true, reason: null, driver: '0.18.0' });
  expect(chatRanOn(onCpu)?.fallback_from).toEqual([]);
});
