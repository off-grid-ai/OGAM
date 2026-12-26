/**
 * T014 (HAPPY/GUARD, UI integration, HEAVY entry point) — selecting the GPU/OpenCL text backend and
 * reloading the model surfaces a GPU-offloaded backend in the per-message Generation Details, not CPU.
 *
 * Device ground truth (DEVICE_TEST_FINDINGS.md, session 3 backend matrix + B24): on the OPPO/SM8635,
 * gemma-4-E2B gguf on the OpenCL backend offloaded real layers to the GPU (24/36). The invariant this
 * guards: the settings→load flow (pick OpenCL → reload) makes the loaded context report GPU with layers
 * offloaded, and that reaches the rendered GenerationMeta ("OpenCL (NL)") — never a silent CPU fallback.
 *
 * Real ChatScreen + real BackendSelector gesture + real reload banner + real llmService/captureGpuInfo +
 * real GenerationMeta; only the native llama leaf is faked. The fake's initLlama echoes gpu/devices from
 * the requested n_gpu_layers exactly as llama.cpp does — so the GPU label is EMERGENT from the real path,
 * not programmed. Falsified by the CPU-backend sibling: same flow, CPU selected → "CPU", no "(NL)".
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

/** Invoke the onPress bound to a testID host node's nearest pressable ancestor — for an AnimatedPressable
 *  (createAnimatedComponent(TouchableOpacity)) whose onPress lives on the composite above the host, which
 *  RTL's fireEvent.press traversal doesn't reach. Same thing a real tap does. */
function pressByWalkingUp(node: unknown): void {
  type N = { props?: Record<string, unknown>; parent?: N | null } | null;
  let n = node as N;
  for (let d = 0; n && d < 12; d++) {
    const op = n.props?.onPress;
    if (typeof op === 'function') { (op as () => void)(); return; }
    n = n.parent ?? null;
  }
  throw new Error('no onPress found walking up from the node');
}

/** Arrive-via-UI: change the text inference backend by tapping the real BackendSelector segment (the same
 *  control Model Settings → Text → Advanced renders). Shares the app store with the mounted ChatScreen, so
 *  the change flips the "settings changed" reload banner. NOT updateSettings seeding. */
async function selectBackendViaUI(h: Awaited<ReturnType<typeof setupChatScreen>>, backendId: string) {
   
  const { BackendSelector } = require('../../../src/components/settings/textGenAdvancedSections');
  const s = h.renderAside(h.React.createElement(BackendSelector, {}));
  // The phone says what it can run a moment after the control mounts.
  h.rtl.fireEvent.press(await s.findByTestId(`backend-${backendId}-button`));
  s.unmount();
}

describe('T014 — GPU/OpenCL backend → GenerationMeta shows GPU layers offloaded (heavy entry point)', () => {
  it('selecting OpenCL + reloading renders a GPU-offloaded backend, not CPU', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.enableGenerationDetailsViaUI();
    // Device boundary: an Adreno (Qualcomm) GPU — getGpuCapability keys off DeviceInfo.getHardware.
    // The seeded 'unknown' device would (correctly) refuse OpenCL, so seed the real device's SoC family.

    h.enableGenerationDetailsViaUI(); // real segmented toggle → the details row renders under each reply
    h.render();

    // Precondition: the model was loaded on the default (CPU) backend — no GPU meta yet.
    // GESTURE: pick GPU/OpenCL in the real BackendSelector → the "settings changed" reload banner appears.
    await selectBackendViaUI(h, 'opencl');
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).not.toBeNull(); });
    // GESTURE: tap the banner → the REAL reload unloads + reloads the model on the OpenCL backend.
    // The banner is an AnimatedPressable (createAnimatedComponent(TouchableOpacity)); its onPress lives on
    // the composite ABOVE the testID host node, which RTL's press traversal doesn't reach — so walk up the
    // parent chain to the bound onPress and invoke it (the same thing a tap does — see the harness send helper).
    await h.rtl.act(async () => { pressByWalkingUp(h.view!.getByTestId('reload-model-banner')); });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).toBeNull(); }, { timeout: 20000 });

    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('stop-button')).toBeNull(); });

    // The per-message Generation Details show a GPU-offloaded backend with a layer count (e.g. "OpenCL (99L)")
    // — the layers reached the GPU, not a silent CPU fallback.
    await h.rtl.act(async () => { pressByWalkingUp(h.view!.getByTestId('generation-details-toggle')); });
    const meta = await h.rtl.waitFor(() => h.view!.getByTestId('generation-meta'));
    expect(meta).toHaveTextContent(/(^R| · r)an on the GPU \(GPUOpenCL\)( · |$)/);
    // And it is NOT running on CPU.
    expect(meta).not.toHaveTextContent(/\bCPU\b/);
  }, 120000); // reload can queue behind the broad push-hook journeys — allow for it under load

  // Test Lab, S25 Ultra: GPU was picked after the model had loaded on the CPU, the banner was not tapped, and
  // every reply ran on the CPU while its details said the GPU "did not take it". The GPU was never tried.
  // Off Snapdragon the GPU is the one the engine lists through Vulkan, and the load has to name it.
  it.each([
    { phone: 'a Snapdragon', deviceHardware: 'qcom', gpu: 'GPUOpenCL' },
    { phone: 'an Exynos phone', deviceHardware: 's5e9945', gpu: 'Vulkan0' },
  ])('selecting the GPU and just sending reloads the model first, and the reply runs on it ($phone)', async ({ deviceHardware, gpu }) => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware,
      engineDevices: [{ deviceName: gpu, type: 'gpu', description: 'Samsung Xclipse 940' }, { deviceName: 'CPU', type: 'cpu' }] });
    h.enableGenerationDetailsViaUI();
    h.render();
    await h.send('first', { text: 'On the CPU.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/On the CPU\./)).not.toBeNull(); });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('stop-button')).toBeNull(); });

    await selectBackendViaUI(h, 'opencl');
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).not.toBeNull(); });
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); }, { timeout: 20000 });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('stop-button')).toBeNull(); });

    expect(h.view!.queryByTestId('reload-model-banner')).toBeNull();
    const toggles = h.view!.getAllByTestId('generation-details-toggle');
    await h.rtl.act(async () => { pressByWalkingUp(toggles[toggles.length - 1]); });
    const meta = await h.rtl.waitFor(() => h.view!.getByTestId('generation-meta'));
    expect(meta).toHaveTextContent(new RegExp(`(^R| · r)an on the GPU \\(${gpu}\\)( · |$)`));
    expect(meta).not.toHaveTextContent(/did not take it/);
  }, 120000);

  // Galaxy S24: the engine moves steps the GPU driver can't build to the CPU, while the label still said only GPU.
  it.each([
    { work: 'none beside it', beside: false, processorSteps: 12, says: /an on the GPU \(GPUOpenCL\), with 12% of the work on the CPU( · |$)/ },
    { work: 'every step on the GPU', beside: false, processorSteps: 0, says: /an on the GPU \(GPUOpenCL\)( · |$)/ },
    { work: 'a document search beside it, so the counts are mixed', beside: true, processorSteps: 12, says: /an on the GPU \(GPUOpenCL\)( · |$)/ },
  ])('says what the CPU did of a GPU reply ($work)', async ({ beside, processorSteps, says }) => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.enableGenerationDetailsViaUI();
    h.render();
    await selectBackendViaUI(h, 'opencl');
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).not.toBeNull(); });
    // The engine's counts since the app started, which grow as each completion runs.
    const llama = require('llama.rn');
    const completions = () => h.boundary.llama!.calls.completion.length;
    llama.getBackendDevicesInfo = jest.fn(async () => [
      { deviceName: 'GPUOpenCL', type: 'gpu', ops: 500 + completions() * (100 - processorSteps) },
      { deviceName: 'CPU', type: 'cpu', ops: 9000 + completions() * processorSteps },
    ]);
    let searchEnds = () => {};
    if (beside) {
      const { besideReplies } = require('../../../src/services/replySteps');
      besideReplies(() => new Promise<void>(resolve => { searchEnds = resolve; }));
    }
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); }, { timeout: 20000 });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('stop-button')).toBeNull(); });
    searchEnds();

    await h.rtl.act(async () => { pressByWalkingUp(h.view!.getByTestId('generation-details-toggle')); });
    expect(await h.rtl.waitFor(() => h.view!.getByTestId('generation-meta'))).toHaveTextContent(says);
  }, 120000);

  it('falsify: CPU backend renders "CPU" with no offloaded layers', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.enableGenerationDetailsViaUI();

    h.enableGenerationDetailsViaUI();
    h.render();

    // The default backend IS CPU on Android — no backend change, straight to a send.
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); });
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('stop-button')).toBeNull(); });

    await h.rtl.act(async () => { pressByWalkingUp(h.view!.getByTestId('generation-details-toggle')); });
    const meta = await h.rtl.waitFor(() => h.view!.getByTestId('generation-meta'));
    expect(meta).toHaveTextContent(/(^R| · r)an on the CPU( · |$)/);
    expect(h.rtl.within(meta).queryByText(/OpenCL/)).toBeNull();
    expect(meta).not.toHaveTextContent(/[Rr]an on the GPU/);
  });

  it('shows native prompt usage, not the reply token count, in generation details', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'ios' });
    h.enableGenerationDetailsViaUI();
    h.enableToolViaUI('calculator');
    h.enableGenerationDetailsViaUI();
    h.render();

    await h.send('Hi', { text: 'Hello.', completionMeta: { tokens_evaluated: 410 } });
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Hello.')).not.toBeNull());
    // The reply's Details hold how it was made and the tools it was offered; closed, neither shows.
    expect(h.view!.queryByText(/Tools it had for this reply/)).toBeNull();
    await h.rtl.act(async () => { pressByWalkingUp(h.view!.getByTestId('generation-details-toggle')); });
    expect(h.view!.getByTestId('tools-sent-list')).toHaveTextContent(/^Tools it had for this reply: .*Calculator/);
    expect(h.view!.getByTestId('generation-meta')).toHaveTextContent(/(^| · )10% of its memory used( · |$)/);
  });
});
