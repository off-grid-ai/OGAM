/**
 * NPU picture models are offered only on Snapdragons whose NPU can run them.
 *
 * SPEC (OGAM user's view): on a Galaxy S20 FE (Snapdragon 865) and a OnePlus Nord CE 2 Lite (Snapdragon 695) the
 * Image tab offered "NPU non-flagship" models, and the engine then failed at start: "Unsupported SnapdragonModel by
 * HTP backend" (Firebase Test Lab, 29 Dec 2026). Their NPU is older than Hexagon v68, the oldest the QNN libraries in
 * the app support. Those phones get the CPU/GPU models. A model already downloaded there stays in the list and says
 * the chip is too old. Every chip that is new enough, or that no source calls too old, keeps its NPU models.
 *
 * Real ModelsScreen, model sheet, chip rule and load check. Fakes only at the device boundary: the RAM sensor, the
 * SoC name, the file system and Hugging Face.
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { lfsFile, serveHfImageCatalog, type HfImageCatalogServer } from '../../harness/hfImageCatalogServer';

const PACKS = ['AbsoluteReality', 'AnythingV5', 'ChilloutMix', 'DreamShaperV8', 'MeinaMixV12', 'QteaMix'];
const CATALOG = {
  mnn: PACKS.map((name, i) => lfsFile(`${name}.zip`, 1_190_000_000 + i * 1_000_000)),
  qnn: PACKS.flatMap((name, i) => ['min', '8gen1'].map(chip => lfsFile(`${name}_qnn2.28_${chip}.zip`, 993_000_000 + i * 1_000_000))),
};

let server: HfImageCatalogServer;
beforeEach(() => { server = serveHfImageCatalog(CATALOG); });
afterEach(() => server.restore());

/** A 12 GB phone with plenty free, so only the chip decides. */
async function phoneWithChip(socModel: string) {
  const boundary = installNativeBoundary({ fs: true, deviceHardware: 'qcom', socModel, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  server.restore();
  server = serveHfImageCatalog(CATALOG);
  const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
  return boundary;
}

/** Every image model the tab can show, once "show all" is on. */
async function offered() {
  const React = require('react');
  const { render, fireEvent, waitFor } = requireRTL();
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const view = render(React.createElement(ModelsScreen));
  fireEvent.press(view.getByText('Image'));
  await waitFor(() => expect(view.getByTestId('image-picks')).toBeTruthy(), { timeout: 5000 });
  fireEvent.press(view.getByTestId('rec-toggle'));
  // The picks go by their family name; the models listed under them say what they run on.
  await waitFor(() => expect(view.getAllByLabelText(/^Download .*\((NPU|GPU)/).length).toBeGreaterThan(0), { timeout: 5000 });
  const picked = (await require('../../../src/services/hardware').hardwareService.getImageModelRecommendation()).recommendedBackend;
  const npu = view.queryAllByLabelText(/^Download .*\(NPU /).length > 0;
  view.unmount();
  return { npu, picked };
}

it.each([
  ['SM8250-AC', 'Galaxy S20 FE, Snapdragon 865'],
  ['SM6375', 'OnePlus Nord CE 2 Lite, Snapdragon 695'],
])('%s (%s): no NPU model, and the CPU/GPU ones are recommended', async socModel => {
  await phoneWithChip(socModel);
  expect(await offered()).toEqual({ npu: false, picked: 'mnn' });
});

it.each([
  ['SM7325-AE', 'Snapdragon 778G+'],
  ['SM7450-AB', 'Snapdragon 7 Gen 1'],
  ['SM8350', 'Snapdragon 888'],
  ['SM8450', 'Snapdragon 8 Gen 1'],
  ['SM7999', 'a chip no list names'],
])('%s (%s): the NPU models stay', async socModel => {
  await phoneWithChip(socModel);
  expect(await offered()).toEqual({ npu: true, picked: 'qnn' });
});

it('a model downloaded before stays in the list, says the chip is too old, and does not start', async () => {
  const boundary = await phoneWithChip('SM8250-AC');
  const React = require('react');
  const { render, waitFor } = requireRTL();
  const { createONNXImageModel } = require('../../utils/factories');
  const { useAppStore } = require('../../../src/stores');
  const { activeModelService } = require('../../../src/services/activeModelService');
  const { ModelSelectorModal } = require('../../../src/components/ModelSelectorModal');
  const model = createONNXImageModel({ id: 'absolutereality_npu_min', name: 'Absolute Reality (NPU non-flagship)', modelPath: '/models/ar', backend: 'qnn', size: 993_451_663 });
  for (const file of ['unet.bin', 'pos_emb.bin', 'token_emb.bin', 'tokenizer.json', 'vae_decoder.bin', 'clip_v2.mnn']) {
    boundary.fs!.seedFile(`/models/ar/${file}`, 1024 * 1024);
  }
  useAppStore.getState().addDownloadedImageModel(model);

  const view = render(React.createElement(ModelSelectorModal, {
    visible: true, initialTab: 'image', onClose: () => {}, onSelectModel: () => {}, onUnloadModel: () => {}, isLoading: false,
  }));
  expect(await view.findByRole('button', { name: 'Absolute Reality (NPU non-flagship)' })).toBeTruthy();
  await waitFor(() => expect(view.getByText(/Requires newer Snapdragon/)).toBeTruthy());

  await expect(activeModelService.loadImageModel(model.id)).rejects.toThrow('Requires newer Snapdragon');
  expect(boundary.diffusion.module.loadModel).not.toHaveBeenCalled();
});
