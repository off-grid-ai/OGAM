/**
 * Device-aware curated-LiteRT download warning — UI-behavior integration test.
 *
 * SPEC (the fix under test, TextModelsTab.buildFileDownloadHandler):
 *   The curated Gemma 4 E4B LiteRT file carries `confirmDownload` ("may exceed your
 *   device's memory"). The warning must be DEVICE-AWARE, not a static per-model flag:
 *     - a device that can run it (large RAM) → tapping Download shows NO warning sheet,
 *       the download just proceeds;
 *     - a device that CANNOT (small RAM, model exceeds ramGB * modelBudgetFraction) →
 *       the over-budget curated file is NOT offered for download on that device.
 *   Falsification: flipping ONLY the device RAM (12 → 4) flips the rendered outcome —
 *   proving the gate is device-aware, not the old static flag that fired on every device.
 *
 *   GAP surfaced by this test: the fix's warning branch is currently UNREACHABLE via the UI
 *   (the file that would trigger it is exactly the file the detail-list device-fit filter
 *   excludes, and the Download control is disabled when incompatible). See the LOW-RAM case
 *   and the report for the details.
 *
 * Doctrine: mount the REAL ModelsScreen in a real React Navigation stack → arrive at the LiteRT
 * detail view via real taps → press the real Download control → assert the RENDERED CustomAlert
 * text (present/absent). REAL: ModelsScreen, TextModelsTab, ModelCard, CustomAlert, the curated
 * registry, the memory-budget math, hardwareService, huggingFaceService, modelManager,
 * backgroundDownloadService, the app/download stores. FAKE only the phone and the network: an
 * Android phone's RAM sensor, disk and native downloader (installNativeBoundary), the Hugging Face
 * API (hfModelApiServer, serving no repos), the safe-area native module and the documents picker.
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { serveHfModelApi } from '../../harness/hfModelApiServer';
import { withNavigator } from '../../harness/realNavigation';

jest.unmock('@react-navigation/native');

jest.mock('react-native-safe-area-context', () => {
  const React2 = require('react');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const passthrough = ({ children, ...props }: any) => {
    const { View } = require('react-native');
    return <View {...props}>{children}</View>;
  };
  return {
    SafeAreaView: passthrough,
    SafeAreaProvider: passthrough,
    SafeAreaInsetsContext: React2.createContext(insets),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
  };
});

jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(),
  types: { allFiles: '*/*' },
  isErrorWithCode: jest.fn(() => false),
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
}));

(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);

const WARNING_MESSAGE = /may exceed your device's memory/;

/**
 * An Android phone with `totalGB` of RAM (the curated LiteRT parent only appears in the recommended
 * list on Android), Hugging Face recommending nothing, and the Models screen open.
 */
async function openModelsOn(totalGB: number, npu?: { model: string; support: Record<string, unknown> }) {
  const boundary = installNativeBoundary({
    download: true, fs: true, ram: { platform: 'android', totalBytes: totalGB * GB, availBytes: (totalGB / 2) * GB },
  });
  serveHfModelApi({ repos: {} });
  if (npu) {
    boundary.litert.module.getNpuSupport.mockResolvedValue(npu.support);
    require('react-native-device-info').getModel.mockReturnValue(npu.model);
  }
  const React = require('react');
  const rtl = requireRTL();
  await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const utils = rtl.render(withNavigator(React.createElement(ModelsScreen)));

  // The curated LiteRT parent recommended card → its detail view.
  await rtl.waitFor(() => expect(utils.getByText('Gemma 4 LiteRT')).toBeTruthy());
  await rtl.act(async () => { rtl.fireEvent.press(utils.getByText('Gemma 4 LiteRT')); });
  await rtl.waitFor(() => expect(utils.getByTestId('model-detail-screen')).toBeTruthy());
  return { rtl, utils, boundary };
}

describe('curated LiteRT E4B download — device-aware memory warning (rendered)', () => {
  it('an iPhone lists the LiteRT models without a search, as Android does', async () => {
    installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 6 * GB } });
    serveHfModelApi({ repos: {} });
    const rtl = requireRTL();
    await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const utils = rtl.render(withNavigator(require('react').createElement(ModelsScreen)));
    await rtl.waitFor(() => expect(utils.getByTestId('models-screen')).toBeTruthy());
    await rtl.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await rtl.waitFor(() => expect(utils.getByText('Gemma 4 LiteRT')).toBeTruthy());
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByText('Gemma 4 LiteRT')); });
    await rtl.waitFor(() => expect(utils.getByTestId('model-detail-screen')).toBeTruthy());
    expect(utils.getByText('Gemma 4 E4B')).toBeTruthy();
    expect(utils.getByText('Gemma 4 E2B')).toBeTruthy();
  });

  it('HIGH-RAM device (12GB): tapping Download on E4B shows NO warning sheet — it just proceeds', async () => {
    // E4B 3.4GB < 12 * 0.70 = 8.4GB → compatible
    const { rtl, utils, boundary } = await openModelsOn(12);
    const { getByText, queryByText, getByTestId } = utils;

    // The E4B file card renders (it fits) and its Download control is present.
    await rtl.waitFor(() => expect(getByText('Gemma 4 E4B')).toBeTruthy());
    // Precondition: the warning is NOT already on screen before we tap.
    expect(queryByText(WARNING_MESSAGE)).toBeNull();

    // The E4B card is second (E2B sorts first, small-first). Its download control:
    await rtl.act(async () => { rtl.fireEvent.press(getByTestId('file-card-1-download')); });

    // Terminal artifact: no warning sheet appeared — the capable device downloads directly.
    await rtl.waitFor(() => expect(queryByText(WARNING_MESSAGE)).toBeNull());
    // And Cancel / Download anyway (the warning's buttons) are absent.
    expect(queryByText('Download anyway')).toBeNull();
    // The download reached the phone's downloader.
    await rtl.waitFor(() => expect(boundary.download!.active().length).toBeGreaterThan(0));
  });

  it('LOW-RAM device (4GB): the LiteRT card is not listed, so it never opens onto "No compatible files found"', async () => {
    // At 4GB both curated files (E2B 2.4GB, E4B 3.4GB) exceed the text budget. The card used to show
    // and open onto an empty detail with nothing to do (found on a 4 GB emulator, 2026-12-20).
    const boundary = installNativeBoundary({
      download: true, fs: true, ram: { platform: 'android', totalBytes: 4 * GB, availBytes: 2 * GB },
    });
    serveHfModelApi({ repos: {} });
    const React = require('react');
    const rtl = requireRTL();
    await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const utils = rtl.render(withNavigator(React.createElement(ModelsScreen)));
    await rtl.waitFor(() => expect(utils.getByTestId('models-screen')).toBeTruthy());
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 50)); });

    // Same screen and same curated files as the 12GB case; only the RAM changed, and the card is gone.
    expect(utils.queryByText('Gemma 4 LiteRT')).toBeNull();
    expect(utils.queryByText('No compatible files found for this model.')).toBeNull();
    expect(boundary.download!.active()).toHaveLength(0);
  });
});

// Pixel 11, 28 Dec 2026: searching "Gemma 4 LiteRT" listed a stranger's upload and not our own card, which holds
// the build for that phone's NPU.
describe('searching for the LiteRT card', () => {
  async function search(totalGB: number, query: string) {
    installNativeBoundary({ download: true, fs: true, ram: { platform: 'android', totalBytes: totalGB * GB, availBytes: (totalGB / 2) * GB } });
    const file = { path: 'model-Q4_K_M.gguf', size: 1_000_000_000 };
    serveHfModelApi({ repos: { 'someone/Gemma 4 LiteRT upload': [file], 'someone/Qwen upload': [file] } });
    const React = require('react');
    const rtl = requireRTL();
    await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const utils = rtl.render(withNavigator(React.createElement(ModelsScreen)));
    await rtl.waitFor(() => expect(utils.getByTestId('search-input')).toBeTruthy());
    await rtl.act(async () => { rtl.fireEvent.changeText(utils.getByTestId('search-input'), query); });
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 900)); });
    await rtl.waitFor(() => expect(utils.getByText(/ upload$/)).toBeTruthy());
    return utils;
  }

  it('lists it first, above other people\'s uploads', async () => {
    const utils = await search(12, 'gemma 4 litert');
    const names = utils.getAllByText(/Gemma 4 LiteRT/).map((n: any) => [n.props.children].flat().join(''));
    expect(names[0]).toBe('Gemma 4 LiteRT');
    expect(names).toHaveLength(2);
  }, 30000);

  it('leaves it out of a search for something else', async () => {
    expect((await search(12, 'qwen')).queryByText('Gemma 4 LiteRT')).toBeNull();
  }, 30000);

  it('leaves it out on a phone it does not fit', async () => {
    expect((await search(4, 'gemma 4 litert')).queryByText('Gemma 4 LiteRT')).toBeNull();
  }, 30000);
});

describe('the LiteRT page on a Pixel with an NPU', () => {
  const pixel10 = (support: Record<string, unknown>) => ({ model: 'Pixel 10 Pro', support: { vendor: 'google-tensor', soc: 'Tensor G5', tensorGeneration: 5, ...support } });

  it('says the NPU driver is too old and hides the NPU build', async () => {
    const { rtl, utils } = await openModelsOn(16, pixel10({ supported: false, reason: 'npu_driver_too_old', driver: '0.14.0' }));
    await rtl.waitFor(() => expect(utils.getByText("This phone's NPU driver is too old (0.14.0, needs 0.18). A system update brings the new one. Until then, models run on the CPU.")).toBeTruthy());
    expect(utils.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 30000);

  it('lists the NPU build when the driver is new enough', async () => {
    const { rtl, utils } = await openModelsOn(16, pixel10({ supported: true, reason: null, driver: '0.18.0' }));
    await rtl.waitFor(() => expect(utils.getByText('Gemma 4 E2B (Tensor NPU)')).toBeTruthy());
    expect(utils.queryByText(/driver is too old/)).toBeNull();
  }, 30000);

  it('says the same on a Pixel 11, known by its chip and not its name', async () => {
    const { rtl, utils } = await openModelsOn(16, { model: 'Some Phone', support: { supported: false, vendor: 'google-tensor', soc: 'Tensor G6', tensorGeneration: 6, reason: 'npu_driver_too_old', driver: '0.17.0' } });
    await rtl.waitFor(() => expect(utils.getByText(/NPU driver is too old \(0\.17\.0, needs 0\.18\)/)).toBeTruthy());
    expect(utils.queryByText('Gemma 4 E2B (Tensor NPU)')).toBeNull();
  }, 30000);
});

// A person who taps Gemma 4 E4B looks for every build of it there, not under a second card named after an engine.
describe('the LiteRT build on the model\'s own page', () => {
  async function openE4B(totalGB: number, withEngine = true) {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: totalGB * GB, availBytes: (totalGB / 2) * GB } });
    if (!withEngine) delete require('react-native').NativeModules.LiteRTModule;
    const repo = 'unsloth/gemma-4-E4B-it-GGUF';
    serveHfModelApi({ repos: { [repo]: [{ path: 'gemma-4-E4B-it-Q4_K_M.gguf', size: 4_977_171_584 }, { path: 'gemma-4-E4B-it-UD-IQ2_M.gguf', size: 3_200_000_000 }, { path: 'mmproj-F16.gguf', size: 990_372_672 }] } });
    const rtl = requireRTL();
    await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const utils = rtl.render(withNavigator(require('react').createElement(ModelsScreen)));
    await rtl.waitFor(() => expect(utils.getByTestId('search-input')).toBeTruthy());
    await rtl.act(async () => { rtl.fireEvent.changeText(utils.getByTestId('search-input'), 'gemma-4-E4B'); });
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 900)); });
    await rtl.waitFor(() => expect(utils.getByText('Gemma 4 E4B')).toBeTruthy());
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByText('Gemma 4 E4B')); });
    await rtl.waitFor(() => expect(utils.getByTestId('file-card-0')).toBeTruthy());
    return { rtl, utils, boundary };
  }

  const chosen = (utils: any, engine: string) => utils.getByTestId(`engine-option-${engine}`).props.accessibilityState.selected;

  it('is the engine the page opens on, and downloads from its own repo', async () => {
    const { rtl, utils, boundary } = await openE4B(12);
    expect(chosen(utils, 'litert')).toBe(true);
    expect(utils.queryByTestId('file-card-1')).toBeNull();
    // The other engine keeps its own sizes, and nothing on either is named after a file.
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('engine-option-llama')); });
    expect(chosen(utils, 'llama')).toBe(true);
    expect(rtl.within(utils.getByTestId('file-card-0')).getByText('Small')).toBeTruthy();
    expect(rtl.within(utils.getByTestId('file-card-1')).getByText('Recommended')).toBeTruthy();
    expect(utils.queryByText(/gemma-4|litertlm|gguf/i)).toBeNull();
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('engine-option-litert')); });
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('file-card-0-download')); });
    await rtl.waitFor(() => expect(boundary.download!.module.startDownload).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining('litert-community/gemma-4-E4B-it-litert-lm') })));
  }, 30000);

  it('is left out when the app does not carry the engine', async () => {
    const { utils } = await openE4B(12, false);
    expect(utils.queryByTestId('engine-option-litert')).toBeNull();
  }, 30000);
});

// "When I click on Qwen 3.5 0.8B, why don't I see the MLX and LiteRT versions of it?" (30 Dec 2026)
describe('every version of a model on its own page', () => {
  const GGUF = 'unsloth/Qwen3.5-0.8B-GGUF';
  const LITERT = 'litert-community/Qwen3.5-0.8B-LiteRT';
  const MLX = 'mlx-community/Qwen3.5-0.8B-MLX-4bit';
  const ODD = 'mlx-community/Qwen3.5-0.8B-MLX-8bit';
  const of = 'base_model:quantized:Qwen/Qwen3.5-0.8B';
  const repos = {
    [GGUF]: [{ path: 'Qwen3.5-0.8B-Q4_K_M.gguf', size: 530_000_000 }],
    [LITERT]: [{ path: 'Qwen3.5-0.8B_int8.litertlm', size: 960_000_000 }],
    [MLX]: [{ path: 'model.safetensors', size: 640_000_000 }, { path: 'config.json', size: 3000 }, { path: 'tokenizer.json', size: 11_000_000 }],
    [ODD]: [{ path: 'model.safetensors', size: 990_000_000 }, { path: 'config.json', size: 3000 }],
  };
  const about = {
    [GGUF]: { tags: ['gguf', of] },
    [LITERT]: { tags: ['litert-lm', of] },
    [MLX]: { tags: ['mlx', '4-bit', of], modelType: 'qwen3_5' },
    [ODD]: { tags: ['mlx', '8-bit', of], modelType: 'a_kind_this_app_cannot_run' },
  };

  async function openQwen(platform: 'ios' | 'android') {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform, totalBytes: 12 * GB, availBytes: 6 * GB } });
    const hf = serveHfModelApi({ repos, about });
    const rtl = requireRTL();
    await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const utils = rtl.render(withNavigator(require('react').createElement(ModelsScreen)));
    await rtl.waitFor(() => expect(utils.getByTestId('search-input')).toBeTruthy());
    await rtl.act(async () => { rtl.fireEvent.changeText(utils.getByTestId('search-input'), 'Qwen3.5-0.8B-GGUF'); });
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 900)); });
    await rtl.waitFor(() => expect(utils.getAllByTestId(/^model-card-\d+$/).length).toBeGreaterThan(0));
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('model-card-0')); });
    await rtl.waitFor(() => expect(utils.getByTestId('engine-option-litert')).toBeTruthy());
    return { rtl, utils, boundary, hf };
  }

  it('an iPhone offers LiteRT, MLX and llama.cpp, and only the MLX kinds it can run', async () => {
    const { rtl, utils } = await openQwen('ios');
    expect(utils.getAllByTestId(/^engine-option-/).map((option: any) => option.props.testID))
      .toEqual(['engine-option-litert', 'engine-option-mlx', 'engine-option-llama']);
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('engine-option-mlx')); });
    // The 8-bit folder is a kind this app cannot run, so 4-bit is all there is, and nothing waits behind it.
    expect(rtl.within(utils.getByTestId('file-card-0')).getByText('Recommended')).toBeTruthy();
    expect(rtl.within(utils.getByTestId('file-card-0')).getByText(/4-bit/)).toBeTruthy();
    expect(utils.queryByTestId('file-card-1')).toBeNull();
    expect(utils.queryByTestId('all-files-toggle')).toBeNull();
  }, 30000);

  it('an Android phone offers LiteRT and llama.cpp, and no MLX', async () => {
    const { utils } = await openQwen('android');
    expect(utils.getByTestId('engine-option-llama')).toBeTruthy();
    expect(utils.queryByTestId('engine-option-mlx')).toBeNull();
  }, 30000);

  it('tapping Download on the MLX version starts the first file of its folder, from its own repo', async () => {
    const { rtl, utils, boundary } = await openQwen('ios');
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('engine-option-mlx')); });
    await rtl.act(async () => { rtl.fireEvent.press(utils.getByTestId('file-card-0-download')); });
    await rtl.waitFor(() => expect(boundary.download!.module.startDownload).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining(MLX), fileName: 'mlx-community_Qwen3.5-0.8B-MLX-4bit/config.json' })));
  }, 30000);
});
