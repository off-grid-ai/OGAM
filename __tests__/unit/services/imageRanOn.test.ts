/** Where a picture ran: every picture engine is planned on the chip the app really asks for, and reports what it knows. */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';

type Phone = { platform: 'ios' | 'android'; gb: number; hardware?: string; soc?: string; ios?: string };

async function onPhone({ platform, gb, hardware, soc, ios }: Phone) {
  installNativeBoundary({ ram: { platform, totalBytes: gb * GB, availBytes: (gb / 2) * GB }, deviceHardware: hardware, socModel: soc });
  if (ios) Object.defineProperty(require('react-native').Platform, 'Version', { configurable: true, value: ios });
  await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
  const engine = require('../../../src/services/ogaiEngine') as typeof import('../../../src/services/ogaiEngine');
  await engine.loadPhoneFacts();
  return engine.imageRanOn;
}

const BIG_IPHONE: Phone = { platform: 'ios', gb: 12, ios: '26.0' };

it('Core ML is planned on the chip it is asked for, and never claims it', async () => {
  expect((await onPhone(BIG_IPHONE))('coreml', true, { requestedDevice: 'metal' }))
    .toMatchObject({ runtime: 'coreml', device: 'unknown', planned: { device: 'metal' }, fallback_from: [] });
  expect((await onPhone({ platform: 'ios', gb: 6, ios: '26.0' }))('coreml', true, { requestedDevice: 'ane' }))
    .toMatchObject({ device: 'unknown', planned: { device: 'ane' }, fallback_from: [] });
});

it('a Core ML model that would not load on the GPU says it moved', async () => {
  const ran = (await onPhone(BIG_IPHONE))('coreml', true, { requestedDevice: 'ane' })!;
  expect(ran).toMatchObject({ device: 'unknown', fallback_from: [{ runtime: 'coreml', device: 'metal' }] });
  expect(ran.fallback_from[0].reason).toContain('ane');
});

it.each([
  { phone: 'an iPhone', on: BIG_IPHONE, planned: 'metal' },
  { phone: 'a Snapdragon phone', on: { platform: 'android', gb: 12, hardware: 'qcom', soc: 'SM8635' } as Phone, planned: 'cpu' },
  { phone: 'a MediaTek phone', on: { platform: 'android', gb: 12, hardware: 'mt6989', soc: 'MT6989' } as Phone, planned: 'vulkan' },
])('sd.cpp on $phone is planned on $planned, and a move to the CPU is named', async ({ on, planned }) => {
  const imageRanOn = await onPhone(on);
  expect(imageRanOn('sd', false, { device: planned as any })).toMatchObject({ runtime: 'sd.cpp', device: planned, planned: { device: planned }, fallback_from: [] });
  expect(imageRanOn('sd', false, { device: 'cpu' })!.fallback_from).toHaveLength(planned === 'cpu' ? 0 : 1);
});
