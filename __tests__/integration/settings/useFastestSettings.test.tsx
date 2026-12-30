/**
 * UI integration — "Use fastest settings" on the Model Settings screen.
 *
 * Real Home picker (to make a model active), real ModelSettingsScreen, real FastestSettingsButton,
 * real fastestSettings service (device read, residency lock, per-backend load + bench, the shared
 * @offgrid/models table) and the real store. Faked only at the device line: llama.rn (initLlama and
 * context.bench report a speed per backend, read off the load params the way the native side runs
 * them), the disk, the RAM sensor and the SoC identity (Snapdragon 8 Gen 3: Adreno GPU + Hexagon NPU).
 *
 * Product rules pinned (the user's view, on the Inference Backend control):
 *  - The button measures the CPU, then the NPU, then the GPU, and stops at the first that is right and faster.
 *  - Right means it gives the next word the same scores as the CPU, at every prompt length tried and while it
 *    carries on; its answer is never judged. No list of models or chips decides this.
 *  - A backend that fails, or that silently runs on the CPU, does not win: the phone stays on the CPU.
 *  - A chip that computes something else than the CPU does not win, however fast, and cannot be chosen until a
 *    later run matches.
 *  - What a chip got wrong counts for the model it was measured with, and for no other. That model runs on the
 *    CPU even while the setting names the chip, and the chat says why.
 *  - A chip that starts its answer sooner wins over one that only writes a little faster.
 *  - A chip that could not be measured is named as that, never as wrong, and can still be chosen.
 *  - A chip that closes the app while it is measured is remembered: after reopening, the app says so and the
 *    next run leaves that chip out and finishes. A newer build of the app measures it again.
 *  - A chip that is slow to get ready (the first GPU load compiles for most of a minute) is still measured.
 *  - A model nobody checked on this NPU is tried there, and runs there once it matched the CPU.
 *  - Cancel stops the run and changes nothing.
 */
import { closeApp, setupChatScreen } from '../../harness/chatHarness';
import { GB, MB } from '../../harness/nativeBoundary';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

jest.mock('@react-native-community/slider', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    const { View } = require('react-native');
    return require('react').createElement(View, props);
  },
}));

/** The CPU's description, inside the backend row's sentence. */
const CPU_DESC = /Always works, at a steady speed\./;

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

/** A Snapdragon 8 Gen 3 phone (12 GB) with a model picked on Home. */
function npuPhone(launch: Partial<Parameters<typeof setupChatScreen>[0]> = {}) {
  return setupChatScreen({ navigation: 'real',
    ...launch,
    engine: 'llama',
    deferInitialLoad: true,
    deviceHardware: 'qcom',
    socModel: launch.socModel ?? 'SM8650',
    modelFileSizeBytes: 500 * MB,
  });
}

/** Open Model Settings on its General tab (the one it opens on), where the backend shows. */
async function openModelSettingsAdvanced(h: Harness) {
  // Model Settings opens inside the app, on its own route.
  const screen = await h.openScreen('ModelSettings');
  // It places every modality, so it leads the General tab: nothing has to open to reach it.
  h.rtl.fireEvent.press(screen.getByTestId('model-settings-tab-general'));
  expect(screen.getByTestId('fastest-settings-button')).toBeTruthy();
  return screen;
}

/** Tap Measure and apply and wait for the run to end. */
async function measure(h: Harness, screen: Awaited<ReturnType<typeof openModelSettingsAdvanced>>) {
  h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
  await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-cancel')).not.toBeNull());
  await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-button')).not.toBeNull(), { timeout: 8000 });
}

describe('Use fastest settings', () => {
  it('tries the NPU first, selects it when it matches the CPU and is faster, and leaves the GPU alone', async () => {
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
    const screen = await openModelSettingsAdvanced(h);

    // BEFORE: the CPU is selected (its description shows, no NPU layer control).
    await h.rtl.waitFor(() => expect(screen.getByTestId('backend-htp-button')).toBeTruthy());
    expect(screen.queryByText(CPU_DESC)).not.toBeNull();
    expect(screen.queryByText('NPU layers')).toBeNull();

    h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
    await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-cancel')).not.toBeNull());
    await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-button')).not.toBeNull(), { timeout: 8000 });

    // AFTER: the NPU is selected and the batch follows it.
    expect(screen.queryByText('NPU layers')).not.toBeNull();
    expect(screen.queryByText(CPU_DESC)).toBeNull();
    // The batch it set is a text control, on the Text tab › Advanced.
    h.rtl.fireEvent.press(screen.getByTestId('model-settings-tab-text'));
    h.rtl.fireEvent.press(screen.getByTestId('text-advanced-toggle'));
    expect(String(screen.getByTestId('batch-size-stepper-value').props.children)).toBe('Auto (512)');
    // Each was really measured, on its own load; the first one that was right and faster ended the run.
    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp']);
    // The measured answer is remembered on this device.
    expect(h.useAppStore.getState().speedBenchmarkBackend).toBe('htp');
  });

  it('stays on the CPU when the NPU fails and the GPU silently ran on the CPU', async () => {
    const h = await npuPhone();
    // The GPU "reports" a high speed, but on 0 offloaded layers: it never ran where we asked.
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 'fail', opencl: { cpuFallback: 30 } });
    const screen = await openModelSettingsAdvanced(h);

    // BEFORE: the user had picked the GPU.
    h.rtl.fireEvent.press(screen.getByTestId('backend-opencl-button'));
    await h.rtl.waitFor(() => expect(screen.queryByText('GPU layers')).not.toBeNull());
    expect(screen.queryByText(CPU_DESC)).toBeNull();

    h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
    await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-cancel')).not.toBeNull());
    await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-button')).not.toBeNull(), { timeout: 8000 });

    // AFTER: the CPU, the only backend that really ran — all three were tried.
    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp', 'opencl']);
    expect(screen.queryByText(CPU_DESC)).not.toBeNull();
    expect(screen.queryByText('GPU layers')).toBeNull();
    expect(screen.queryByText('NPU layers')).toBeNull();
  });

  it('a fast GPU that answers wrongly does not win, and cannot be chosen until it answers right', async () => {
    const h = await npuPhone();
    const llama = h.boundary.llama!;
    llama.scriptBench({ cpu: 9, htp: 'fail', opencl: 40 });
    llama.scriptWrongChips({ opencl: 'always' });
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);
    expect(screen.queryByText(CPU_DESC)).not.toBeNull();
    expect(screen.getByText(/The GPU answered wrongly when this model was measured/)).toBeTruthy();
    h.rtl.fireEvent.press(screen.getByTestId('backend-opencl-button'));
    expect(screen.queryByText('GPU layers')).toBeNull();

    llama.scriptWrongChips({});
    await measure(h, screen);
    expect(screen.queryByText('GPU layers')).not.toBeNull();
    expect(screen.queryByTestId('backend-wrong-answers')).toBeNull();
  });

  it.each(['one length', 'carrying on'] as const)('an NPU that is wrong only at %s does not win; the GPU is tried next', async how => {
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 40, opencl: 14 });
    h.boundary.llama!.scriptWrongChips({ htp: how });
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);
    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp', 'opencl']);
    expect(screen.queryByText('GPU layers')).not.toBeNull();
    expect(screen.getByTestId('backend-wrong-answers')).toHaveTextContent(/^The NPU \(Beta\) answered wrongly/);
  });

  it('a Snapdragon 8 Gen 2 tries its NPU with a model nobody checked there, and chat then runs on it', async () => {
    const h = await npuPhone({ socModel: 'SM8550', modelName: 'Qwen3.5 0.8B', modelFileName: 'Qwen3.5-0.8B-Q4_0.gguf' });
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 7 });
    const screen = await openModelSettingsAdvanced(h);
    await h.rtl.waitFor(() => expect(screen.queryByTestId('backend-npu-not-offered')).not.toBeNull());
    await measure(h, screen);
    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp']);
    expect(screen.queryByText('NPU layers')).not.toBeNull();
    const before = h.boundary.llama!.calls.initLlama.length;
    await h.openTab('HomeTab');
    h.render();
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(), { timeout: 8000 });
    expect(h.boundary.llama!.calls.initLlama.slice(before).find((p: { embedding?: boolean }) => !p.embedding)).toEqual(expect.objectContaining({ devices: ['HTP0', 'CPU'] }));
  }, 30000);

  it.each([['wrong', 'cpu'], ['right', 'opencl']])('a Snapdragon 8 Gen 1 GPU that is %s ends on the %s', async (how, ends) => {
    const h = await npuPhone({ socModel: 'SM8450' });
    h.boundary.llama!.scriptBench({ cpu: 9, opencl: 30 });
    h.boundary.llama!.scriptWrongChips(how === 'wrong' ? { opencl: 'always' } : {});
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);
    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'opencl']);
    expect(h.useAppStore.getState().settings.inferenceBackend).toBe(ends);
    expect(Object.values(h.useAppStore.getState().measuredChips)[0]).toEqual(expect.objectContaining(how === 'wrong' ? { wrong: ['opencl'] } : { right: ['opencl'] }));
  });

  it('picks the GPU that starts its answer sooner over a CPU that writes a little faster', async () => {
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 45.2, htp: 'fail', opencl: 44.8 });
    h.boundary.llama!.scriptBenchReads({ cpu: 330, opencl: 500 });
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);
    expect(screen.queryByText('GPU layers')).not.toBeNull();
    expect(screen.queryByText(CPU_DESC)).toBeNull();
  });

  it('a chip that is wrong with one model can still win with another, and the first model stays on the CPU', async () => {
    const h = await npuPhone({
      modelName: 'Model A',
      extraModels: [{ id: 'b', name: 'Model B', fileName: 'model-b.gguf', fileSizeBytes: 500 * MB, engine: 'llama' }],
    });
    const llama = h.boundary.llama!;
    const { activeModelId: modelA, setActiveModelId } = h.useAppStore.getState();
    llama.scriptBench({ cpu: 9, htp: 'fail', opencl: 40 });
    llama.scriptWrongChips({ opencl: 'always' });
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);
    expect(screen.getByText(/The GPU answered wrongly when this model was measured/)).toBeTruthy();

    // Model B: nothing is held against the GPU, and it wins.
    await h.rtl.act(async () => setActiveModelId('b'));
    expect(screen.queryByTestId('backend-wrong-answers')).toBeNull();
    llama.scriptWrongChips({});
    await measure(h, screen);
    expect(screen.queryByText('GPU layers')).not.toBeNull();

    // Back on Model A: the setting still names the GPU, but this model shows, and loads, on the CPU.
    await h.rtl.act(async () => setActiveModelId(modelA));
    expect(screen.getByTestId('backend-wrong-answers')).toHaveTextContent(/^The GPU answered wrongly/);
    expect(screen.queryByText(CPU_DESC)).not.toBeNull();
    const before = llama.calls.initLlama.length;
    await h.openTab('HomeTab');
    h.render();
    await h.send('hello', { text: 'Hi there.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/Hi there\./)).not.toBeNull(), { timeout: 8000 });
    const loads = llama.calls.initLlama.slice(before).filter((p: { embedding?: boolean }) => !p.embedding);
    expect(loads.map((p: { n_gpu_layers?: number }) => p.n_gpu_layers)).toEqual([0]);
    expect(h.view!.queryByText(/The GPU answers wrongly with this model, so it runs on the CPU/)).not.toBeNull();
  }, 30000);

  it('chips that take most of a minute to get ready are all measured', async () => {
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 8, opencl: 24 });
    const screen = await openModelSettingsAdvanced(h);
    // Every load takes 40 seconds on the phone's clock.
    const init = h.boundary.llama!.module.initLlama as jest.Mock;
    const load = init.getMockImplementation()!;
    const realNow = Date.now;
    let ahead = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
    init.mockImplementation(async (...args: unknown[]) => { ahead += 40_000; return load(...args); });
    try {
      await measure(h, screen);
    } finally {
      clock.mockRestore();
      init.mockImplementation(load);
    }

    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp', 'opencl']);
    expect(screen.queryByText('GPU layers')).not.toBeNull();
  });

  it('a Nord 5 is not offered its NPU with an unchecked model, and is with one checked there, which wins when it is fastest', async () => {
    const checked = 'LiquidAI/LFM3-VL-2B-GGUF/LFM3-VL-2B-Q4_K_M.gguf';
    const h = await npuPhone({
      socModel: 'SM8635',
      extraModels: [{ id: checked, name: 'LFM3-VL-2B', fileName: 'LFM3-VL-2B-Q4_K_M.gguf', fileSizeBytes: 500 * MB, engine: 'llama' }],
    });
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
    const screen = await openModelSettingsAdvanced(h);
    // The first model has not been checked on this NPU: the app says so, and does not offer it.
    await h.rtl.waitFor(() => expect(screen.queryByTestId('backend-npu-not-offered')).not.toBeNull());
    await h.rtl.act(async () => h.useAppStore.getState().setActiveModelId(checked));
    await h.rtl.waitFor(() => expect(screen.queryByTestId('backend-htp-button')).not.toBeNull());
    await measure(h, screen);

    expect(h.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp']);
    expect(screen.queryByText('NPU layers')).not.toBeNull();
  });

  it('a chip that could not be measured is not called wrong, and can still be chosen', async () => {
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 'fail' });
    h.boundary.llama!.scriptWrongChips({ htp: 'always' });
    const screen = await openModelSettingsAdvanced(h);
    await measure(h, screen);

    expect(screen.queryByText(CPU_DESC)).not.toBeNull();
    expect(screen.getByTestId('backend-unmeasured')).toHaveTextContent(/^The GPU stopped while being measured/);
    expect(screen.getByTestId('backend-wrong-answers')).toHaveTextContent(/^The NPU \(Beta\) answered wrongly/);
    h.rtl.fireEvent.press(screen.getByTestId('backend-opencl-button'));
    await h.rtl.waitFor(() => expect(screen.queryByText('GPU layers')).not.toBeNull());

    // Measured fine the next time: the note goes.
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 24, opencl: 14 });
    await measure(h, screen);
    expect(screen.queryByTestId('backend-unmeasured')).toBeNull();
  });

  it('a chip that closes the app while it is measured is left out of the next run, until the app is updated', async () => {
    const storageModule = require('@react-native-async-storage/async-storage');
    const storage = storageModule.default ?? storageModule;
    const h = await npuPhone();
    h.boundary.llama!.scriptBench({ cpu: 9, htp: 7, opencl: 'hang' });
    const screen = await openModelSettingsAdvanced(h);
    h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
    await h.rtl.waitFor(() => expect(h.boundary.llama!.calls.bench).toHaveLength(3), { timeout: 8000 });
    // The system kills the app here: nothing after this moment reaches the disk.
    const onDisk = await storage.multiGet(await storage.getAllKeys());
    await h.rtl.act(async () => { h.boundary.llama!.releaseBench(); });
    await closeApp();
    await storage.clear();
    await storage.multiSet(onDisk);

    const again = await npuPhone({ relaunched: true });
    again.boundary.llama!.scriptBench({ cpu: 9, htp: 7, opencl: 40 });
    const reopened = await openModelSettingsAdvanced(again);
    expect(reopened.getByTestId('backend-closed-app')).toHaveTextContent(/^The app closed while the GPU was being measured/);
    await measure(again, reopened);
    expect(again.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp']);
    expect(reopened.queryByText(CPU_DESC)).not.toBeNull();
    expect(reopened.getByTestId('backend-closed-app')).toBeTruthy();

    // The app is updated: the GPU is measured again, and wins.
    require('react-native-device-info').getBuildNumber.mockReturnValue('999999');
    await measure(again, reopened);
    expect(again.boundary.llama!.calls.bench.map(b => b.backend)).toEqual(['cpu', 'htp', 'cpu', 'htp', 'opencl']);
    expect(reopened.queryByText('GPU layers')).not.toBeNull();
    expect(reopened.queryByTestId('backend-closed-app')).toBeNull();
  });

  it('a phone under 6 GB goes to the CPU without measuring anything', async () => {
    const h = await setupChatScreen({ navigation: 'real',
      engine: 'llama',
      deferInitialLoad: true,
      deviceHardware: 'qcom',
      socModel: 'SM8650',
      ram: { platform: 'android', totalBytes: 4 * GB, availBytes: 2.5 * GB },
      modelFileSizeBytes: 400 * MB,
    });
    // Chosen before the app stopped offering the GPU where memory allows it no layers.
    const { useAppStore } = require('../../../src/stores/appStore');
    useAppStore.getState().updateSettings({ inferenceBackend: 'opencl' });
    const screen = await openModelSettingsAdvanced(h);
    // The choice made earlier still shows, so it can be changed back.
    expect(screen.queryByTestId('backend-opencl-button')).not.toBeNull();

    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
    });
    await h.rtl.waitFor(() => expect(screen.queryByText(CPU_DESC)).not.toBeNull());
    expect(screen.queryByText('GPU layers')).toBeNull();
    expect(useAppStore.getState().settings.inferenceBackend).toBe('cpu');
    expect(screen.queryByTestId('backend-opencl-button')).toBeNull();
    expect(h.boundary.llama!.calls.bench).toHaveLength(0);
    expect(h.boundary.llama!.calls.initLlama).toHaveLength(0);
  });

  it('Cancel stops the run and leaves your settings as they were', async () => {
    const h = await npuPhone();
    // The CPU measurement hangs, so the run is genuinely in progress when Cancel is pressed.
    h.boundary.llama!.scriptBench({ cpu: 'hang', htp: 50, opencl: 40 });
    const screen = await openModelSettingsAdvanced(h);

    h.rtl.fireEvent.press(screen.getByTestId('backend-opencl-button'));
    await h.rtl.waitFor(() => expect(screen.queryByText('GPU layers')).not.toBeNull());

    h.rtl.fireEvent.press(screen.getByTestId('fastest-settings-button'));
    const cancel = await h.rtl.waitFor(() => screen.getByTestId('fastest-settings-cancel'));
    await h.rtl.waitFor(() => expect(h.boundary.llama!.calls.bench).toHaveLength(1));
    h.rtl.fireEvent.press(cancel);
    // The in-flight measurement returns (native finishes its step).
    await h.rtl.act(async () => { h.boundary.llama!.releaseBench(); });

    await h.rtl.waitFor(() => expect(screen.queryByTestId('fastest-settings-button')).not.toBeNull(), { timeout: 8000 });
    // Nothing else was measured and nothing changed: still the GPU the user picked.
    expect(h.boundary.llama!.calls.bench).toHaveLength(1);
    expect(screen.queryByText('GPU layers')).not.toBeNull();
    expect(screen.queryByText('NPU layers')).toBeNull();
    expect(h.useAppStore.getState().speedBenchmarkBackend).toBeNull();
  });
});
