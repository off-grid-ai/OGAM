/**
 * HAPPY-PATH (UI, BEHAVIORAL) — image generation across compute backends via the REAL ChatScreen: the user
 * turns on the image-mode toggle (ON/force) and sends; the generated image's details show the correct
 * chip: MNN names the chip that drew it, so a Snapdragon phone says GPU, or CPU when the GPU failed there; a phone
 * whose GPU is unproven draws on the CPU and says so · iOS → "Core ML".
 *
 * Only the native diffusion + LiteRT leaves are faked. The image model is DOWNLOADED (boundary) and ACTIVATED
 * by the real toggle gesture (not setState). Generation details are turned on via the real toggle.
 * (MNN(CPU) needs the GPU-Acceleration setting OFF; NPU(qnn) requires the device to report a Qualcomm NPU —
 * on the generic faked device qnn CORRECTLY refuses ("NPU models require a Qualcomm Snapdragon processor"),
 * which is real behavior, not a test gap. Both are covered at the service/meta layer, not duplicated here.)
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

type Cfg = { label: string; backend: 'mnn' | 'coreml'; platform: 'ios' | 'android'; expected: string; hardware?: string; drewOn?: string };
const CONFIGS: Cfg[] = [
  { label: 'MNN on a Snapdragon GPU', backend: 'mnn', platform: 'android', expected: 'ran on the GPU', hardware: 'qcom', drewOn: 'opencl' },
  { label: 'MNN when that GPU fails', backend: 'mnn', platform: 'android', expected: 'ran on the CPU', hardware: 'qcom', drewOn: 'cpu' },
  { label: 'MNN on another GPU', backend: 'mnn', platform: 'android', expected: 'ran on the CPU', hardware: 'mt6989', drewOn: 'cpu' },
  { label: 'Metal (Core ML, iOS)', backend: 'coreml', platform: 'ios', expected: 'Core ML' },
];

describe('happy — image generation shows the correct backend label (heavy entry point)', () => {
  it.each(CONFIGS)('$label: produces an image and the details show "$expected"', async (cfg) => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: cfg.platform, deviceHardware: cfg.hardware });
    const { generateImage } = h.boundary.diffusion.module;
    const draw = generateImage.getMockImplementation()!;
    if (cfg.drewOn) generateImage.mockImplementation(async (params: unknown) => ({ ...(await draw(params)), device: cfg.drewOn }));
    h.enableGenerationDetailsViaUI(); // turn details on BEFORE mounting the chat (separate render)
    h.render();
    await h.placeImageModel({ backend: cfg.backend });

    await h.cycleImageMode(); // auto → ON(force); the toggle also ACTIVATES the downloaded image model
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
    await h.tapSend('a fox in snow');

    // A real image was produced through the real service + native generateImage...
    await h.rtl.waitFor(() => { expect(h.boundary.diffusion.calls.generateImage.length).toBe(1); });
    // ...and the user sees the correct backend label in the message details.
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => h.view!.getByTestId('generation-details-toggle')));
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(cfg.expected, { exact: false })).not.toBeNull(); });
  });

  // Only a GPU model sets itself up on the phone. The Nord 5 said "Optimizing GPU for your device (a few minutes, one-time)..." over a picture its NPU drew.
  it.each([
    { on: 'NPU', backend: 'qnn' as const, says: false },
    { on: 'GPU', backend: 'mnn' as const, says: true },
  ])('a first picture on the $on says it takes longer: $says', async ({ backend, says }) => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android', deviceHardware: 'qcom', socModel: 'SM8635' });
    h.boundary.diffusion.module.isNpuSupported?.mockResolvedValue(true);
    await h.generateImageViaUI({ backend, hold: true });
    await h.openMediaSheet();
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(says ? /The first picture takes/ : /Starting image generation|Generating image/)).not.toBeNull(); });
    expect(h.view!.queryAllByText(/The first picture takes/).length > 0).toBe(says);
  });
});
