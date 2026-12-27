/**
 * RED-FLOW (UI integration, HEAVY entry point) — when the user selects a GPU backend and the GPU init
 * fails, the CPU fallback must be VISIBLE in the chat, not silent. Device ground truth (offgrid-debug.log
 * 2026-07-13 18:57, gemma-4-E2B on Adreno 735): user set Backend=GPU + reloaded → "OpenCL backend —
 * offloading 24 layers to GPU" → "Attempt 1/3 failed (GPU): GPU context init timed out after 8000ms" →
 * CPU init succeeded → the turn ran at 3.4 tok/s on CPU. The ONLY tell was the meta line, which is gated
 * behind Show Generation Details (off by default) — the user reported it as "GPU selected but CPU".
 *
 * SPEC (product view): a user who explicitly selected GPU and got CPU must SEE that downgrade happen —
 * a system notice in the conversation — without needing any debug/details setting. T016 already guards
 * that the fallback is graceful and the meta truthful; THIS guards that it is never silent.
 *
 * Real ChatScreen + real BackendSelector + real reload banner + real llmService/initContextWithFallback;
 * fakes only at the llama.rn boundary (initLlama with n_gpu_layers>0 rejects — the timeout's shape).
 * Show Generation Details stays OFF — the notice must not depend on it.
 *
 * RED on HEAD: no such notice exists anywhere in the app.
 * Falsifier inside: the same reload with a HEALTHY GPU init shows NO notice (it is a fallback notice,
 * not a load-time banner).
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

function pressByWalkingUp(node: unknown): Promise<void> {
  type N = { props?: Record<string, unknown>; parent?: N | null } | null;
  let n = node as N;
  for (let d = 0; n && d < 12; d++) {
    const op = n.props?.onPress;
    if (typeof op === 'function') return Promise.resolve((op as () => void | Promise<void>)());
    n = n.parent ?? null;
  }
  throw new Error('no onPress found walking up from the node');
}

async function selectBackendViaUI(h: Awaited<ReturnType<typeof setupChatScreen>>, backendId: string) {
   
  const { BackendSelector } = require('../../../src/components/settings/textGenAdvancedSections');
  const s = h.rtl.render(h.React.createElement(BackendSelector, {}));
  // The phone says what it can run a moment after the control mounts.
  h.rtl.fireEvent.press(await s.findByTestId(`backend-${backendId}-button`));
  s.unmount();
}

async function reloadOnOpenCL(h: Awaited<ReturnType<typeof setupChatScreen>>) {
  await selectBackendViaUI(h, 'opencl');
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).not.toBeNull(); });
  await h.rtl.act(async () => { await pressByWalkingUp(h.view!.getByTestId('reload-model-banner')); });
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).toBeNull(); }, { timeout: 20000 });
}

describe('GPU fallback notice — a GPU-selected load that lands on CPU is visibly reported (device 18:57)', () => {
  it('shows a CPU-fallback notice in the conversation when the GPU init fails (details OFF)', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.render();

    // A live conversation exists (the user was chatting when they changed the backend, as on device).
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); });

    // PRE-CONDITION: no fallback notice is on screen before the reload.
    expect(h.view!.queryByText(/running on CPU/i)).toBeNull();

    // Device boundary: the GPU/OpenCL context init times out (B24's exact failure shape).
    h.boundary.llama!.scriptGpuInitFailure();
    await reloadOnOpenCL(h);

    // RED on HEAD: the downgrade is silent — no notice renders anywhere.
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/running on CPU/i)).not.toBeNull(); }, { timeout: 20000 });
  }, 30000);

  // Test Lab, S25 Ultra: the OpenCL driver aborted the whole app while the model loaded, so no fallback ran and
  // every later load died the same way. A death leaves the marker an earlier launch wrote before native init.
  it('after a GPU load that closed the app, the model runs on the CPU and says why; picking the GPU again retries it', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom', deferInitialLoad: true });
    h.render();
    await selectBackendViaUI(h, 'opencl');
    await h.settle(50); // picking the chip forgets earlier deaths; this one comes after it
    const mod = require('@react-native-async-storage/async-storage');
    const storage = mod.default ?? mod;
    const { useAppStore } = require('../../../src/stores');
    const modelPath = useAppStore.getState().downloadedModels[0].filePath;
    await storage.setItem('offgrid.llm.gpuLoadInFlight', JSON.stringify({ modelPath, launch: 'the launch that died' }));
    const chatLoads = () => h.boundary.llama!.calls.initLlama.filter((p: { embedding?: boolean }) => !p.embedding);

    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); }, { timeout: 20000 });
    expect(chatLoads().map((p: { n_gpu_layers?: number }) => p.n_gpu_layers)).toEqual([0]);
    expect(h.view!.queryByText(/The GPU closed the app while loading this model, so it runs on the CPU/)).not.toBeNull();

    await selectBackendViaUI(h, 'opencl');
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('reload-model-banner')).not.toBeNull(); });
    await h.send('again', { text: 'Back on the chip.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Back on the chip\./)).not.toBeNull(); }, { timeout: 20000 });
    expect(chatLoads().at(-1)!.n_gpu_layers).toBeGreaterThan(0);
    // This load came back, so nothing is left to blame the GPU for.
    expect(await storage.getItem('offgrid.llm.gpuLoadInFlight')).toBeNull();
  }, 60000);

  // Engine .10, Adreno 830 with a hybrid model: the load succeeds, but on the CPU, and the engine says why.
  it('says so when the engine itself moves the model to the CPU, and keeps its reason with the reply', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.render();
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); });

    const initLlama = h.boundary.llama!.module.initLlama as jest.Mock;
    const load = initLlama.getMockImplementation()!;
    initLlama.mockImplementation(async (params: { n_gpu_layers?: number }) => {
      const context = await load(params);
      if (!params.n_gpu_layers) return context;
      return Object.assign(context, { gpu: false, devices: ['CPU'], gpuFallbackFrom: 'opencl', reasonNoGPU: 'Ran on the CPU: adreno 830 hybrid decode bug: this model answers wrongly on the GPU, so it runs on the CPU' });
    });
    await reloadOnOpenCL(h);
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/^This model answers wrongly on the GPU, so it runs on the CPU\.$/)).not.toBeNull(); }, { timeout: 20000 });

    await h.send('again', { text: 'From the CPU.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/From the CPU\./)).not.toBeNull(); }, { timeout: 20000 });
    const { useChatStore } = require('../../../src/stores');
    const reply = useChatStore.getState().conversations.flatMap((c: { messages: unknown[] }) => c.messages).findLast((m: { content: string }) => m.content.includes('From the CPU.'));
    expect(reply.generationMeta).toMatchObject({ gpu: false, engine: { device: 'cpu', fallback_from: [{ device: 'opencl', reason: 'adreno 830 hybrid decode bug: this model answers wrongly on the GPU, so it runs on the CPU' }] } });
  }, 60000);

  it('falsify: a healthy GPU reload shows NO fallback notice', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', deviceHardware: 'qcom' });
    h.render();

    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(); });

    // No GPU-init failure: the OpenCL offload succeeds — the notice must NOT appear.
    await reloadOnOpenCL(h);
    await h.settle(200);
    expect(h.view!.queryByText(/running on CPU/i)).toBeNull();
  }, 30000);
});
