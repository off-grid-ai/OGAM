/**
 * The text-model NPU (Beta) is offered only on Hexagon v75 and newer.
 *
 * Device ground truth: on Hexagon v73 (OnePlus Nord 5, SM8635) the NPU's matrix unit gives wrong answers
 * (a garbled Llama 3.2 1B reply in the dev app); on v75/v79/v81 (SM8650, SM8750, SM8850) the NPU answers
 * match the CPU word for word (Firebase Test Lab runs, 25 Dec 2026).
 *
 * Real BackendSelector + real hardwareService; only the device identity leaves (getHardware, SoC model)
 * are set by the harness.
 */
import { setupChatScreen } from '../../harness/chatHarness';

async function hardwareChoicesOn(socModel: string) {
  const h = await setupChatScreen({
    engine: 'llama',
    platform: 'android',
    deferInitialLoad: true,
    deviceHardware: 'qcom',
    socModel,
    modelFileName: 'Llama-3.2-1B-Instruct-Q4_0.gguf',
  });
  const { BackendSelector } = require('../../../src/components/settings/textGenAdvancedSections');
  const s = h.rtl.render(h.React.createElement(BackendSelector, {}));
  await h.rtl.waitFor(() => { expect(s.queryByTestId('backend-opencl-button')).not.toBeNull(); });
  return s;
}

describe('Text model hardware: NPU (Beta) only on Hexagon v75 and newer', () => {
  it('offers CPU and GPU but no NPU on a Snapdragon 8s Gen 3 (SM8635, Hexagon v73)', async () => {
    const s = await hardwareChoicesOn('SM8635');
    expect(s.queryByTestId('backend-cpu-button')).not.toBeNull();
    expect(s.queryByTestId('backend-htp-button')).toBeNull();
    expect(s.queryByText('NPU (Beta)')).toBeNull();
  });

  it('offers NPU (Beta) on a Snapdragon 8 Gen 3 (SM8650, Hexagon v75)', async () => {
    const s = await hardwareChoicesOn('SM8650');
    await s.findByTestId('backend-htp-button');
    expect(s.getByText('NPU (Beta)')).toBeTruthy();
  });
});
