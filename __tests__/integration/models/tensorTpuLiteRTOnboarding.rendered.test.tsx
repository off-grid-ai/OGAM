/**
 * Pixel 10 (Tensor G5): its TPU runs only LiteRT builds compiled for it, and its GPU has no working
 * LiteRT path, so onboarding offers the builds compiled for this phone's Tensor generation there, and nowhere
 * else, since no other phone can run them.
 *
 * Real AdvancedSetupScreen + real hardwareService + curated registry; fakes ONLY the native boundary
 * (the LiteRT module's TPU probe answers like a Pixel 10, or like any other phone).
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';

async function renderOnboarding(tpu: { supported: boolean; soc: string; tensorGeneration: number | null; reason: string | null }) {
  const boundary = installNativeBoundary({ ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  boundary.litert.module.getNpuSupport.mockResolvedValue(tpu);
  const React = require('react');
  const rtl = requireRTL();
  const { hardwareService } = require('../../../src/services/hardware');
  const { AdvancedSetupScreen } = require('../../../src/screens/ModelDownloadScreen');
  await hardwareService.getDeviceInfo();
  const nav: any = { navigate: () => {}, goBack: () => {}, setOptions: () => {}, addListener: () => () => {}, replace: () => {} };
  const view = rtl.render(React.createElement(AdvancedSetupScreen, { navigation: nav }));
  await rtl.waitFor(() => { expect(view.getByTestId('onboarding-litert-model-1')).toBeTruthy(); }, { timeout: 10000 });
  return { rtl, view };
}

describe('Tensor NPU LiteRT builds in onboarding', () => {
  it('offers no Tensor build on a Pixel 8 (Tensor G3): none is proven there yet', async () => {
    const { view } = await renderOnboarding({ supported: true, soc: 'Tensor G3', tensorGeneration: 3, reason: null });
    expect(view.queryByText('Gemma 3 1B (Tensor NPU)')).toBeNull();
    expect(view.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 60000);

  it('offers no Tensor build on a Pixel 9 (Tensor G4): none is proven there yet', async () => {
    const { view } = await renderOnboarding({ supported: true, soc: 'Tensor G4', tensorGeneration: 4, reason: null });
    expect(view.queryByText('Gemma 3 1B (Tensor NPU)')).toBeNull();
    expect(view.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 60000);

  it('offers Gemma 3 1B (Tensor NPU) on a Pixel 10 (Tensor G5), the build proven there', async () => {
    const { view } = await renderOnboarding({ supported: true, soc: 'Tensor G5', tensorGeneration: 5, reason: null });
    expect(view.getByText('Gemma 3 1B (Tensor NPU)')).toBeTruthy();
    expect(view.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 60000);

  it('offers no Tensor build on a Pixel 11 (Tensor G6): none is proven there yet', async () => {
    const { view } = await renderOnboarding({ supported: true, soc: 'Tensor G6', tensorGeneration: 6, reason: null });
    expect(view.queryByText('Gemma 3 1B (Tensor NPU)')).toBeNull();
    expect(view.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 60000);

  it('offers none on a phone without a usable Tensor NPU', async () => {
    const { view } = await renderOnboarding({ supported: false, soc: 'SM8650', tensorGeneration: null, reason: 'not_tensor' });
    expect(view.queryByText('Gemma 3 1B (Tensor NPU)')).toBeNull();
    expect(view.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 60000);
});
