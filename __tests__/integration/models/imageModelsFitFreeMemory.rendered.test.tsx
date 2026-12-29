/**
 * The app picks an image model only where the phone can really draw with it, and says so before a download
 * that will not fit.
 *
 * SPEC (OGAM user's view): in Dec 2026, 80 of the 100 people on 7 GB Android phones who asked for a picture
 * were refused for memory, on models the Image tab recommends to that phone. The tab judged the
 * phone by its total memory; the load gate reads what is free. Now both use the gate's rule, at the free
 * memory a phone of that size usually has. A model that will not fit can still be downloaded: the app first
 * says how much it needs, how much the phone has, and which model fits.
 *
 * Real ModelsScreen, AutoSetupScreen, recommendation, memory rule and residency manager. Fakes only at the
 * device boundary: the RAM sensor, the SoC, the file system and Hugging Face.
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { lfsFile, serveHfImageCatalog, type HfImageCatalogServer } from '../../harness/hfImageCatalogServer';

const PACK_BYTES = 1_190_000_000;
const CATALOG = { mnn: ['AbsoluteReality.zip', 'AnythingV5.zip'].map(name => lfsFile(name, PACK_BYTES)) };

let server: HfImageCatalogServer;
beforeEach(() => { server = serveHfImageCatalog(CATALOG); });
afterEach(() => server.restore());

async function openImageTab(totalGB: number, freeGB: number) {
  installNativeBoundary({ fs: true, download: true, deviceHardware: 'mt6989', ram: { platform: 'android', totalBytes: totalGB * GB, availBytes: freeGB * GB } });
  server.restore();
  server = serveHfImageCatalog(CATALOG);
  const React = require('react');
  const { render, fireEvent } = requireRTL();
  const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const view = render(React.createElement(ModelsScreen));
  fireEvent.press(view.getByText('Image'));
  return view;
}

it('a 7 GB phone is picked nothing, is told why, and can still download any model after being told', async () => {
  const view = await openImageTab(7, 2.5);
  const { waitFor, fireEvent } = requireRTL();

  await waitFor(() => expect(view.getByText("This phone usually doesn't have enough free memory to make pictures. Tap ★ to see every model.")).toBeTruthy(), { timeout: 5000 });
  expect(view.queryByTestId('image-picks')).toBeNull();

  fireEvent.press(view.getByTestId('rec-toggle'));
  fireEvent.press(await view.findByLabelText('Download Absolute Reality (GPU)'));

  expect(await view.findByText(
    'Absolute Reality (GPU) needs about 3.8 GB of free memory. This phone usually has about 2.8 GB. No picture model fits that.',
  )).toBeTruthy();
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  expect(Object.keys(useDownloadStore.getState().downloads)).toHaveLength(0);

  fireEvent.press(view.getByText('Download Anyway'));
  await waitFor(() => expect(Object.keys(useDownloadStore.getState().downloads)).toHaveLength(1));
});

it('a 12 GB phone with a model that fits is offered it in place of one that does not', async () => {
  const view = await openImageTab(11, 4.3);
  const { waitFor, fireEvent } = requireRTL();

  await waitFor(() => expect(view.getByTestId('image-picks')).toBeTruthy(), { timeout: 5000 });
  fireEvent.press(view.getByTestId('rec-toggle'));
  fireEvent.press(await view.findByLabelText('Download FLUX.2 klein 4B (Light)'));

  expect(await view.findByText(/FLUX\.2 klein 4B \(Light\) needs about \d\.\d GB of free memory\. This phone usually has about 4\.3 GB\. .+ fits\./)).toBeTruthy();
  fireEvent.press(view.getByText(/^Download (Absolute Reality|Anything V5) \(GPU\)$/));
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  await waitFor(() => expect(Object.keys(useDownloadStore.getState().downloads)).toHaveLength(1));
  expect(Object.keys(useDownloadStore.getState().downloads)[0]).toMatch(/absolutereality|anythingv5/i);
});

it.each([
  { platform: 'android', totalGB: 5, freeGB: 1.9 },
  { platform: 'android', totalGB: 7, freeGB: 2.8 },
  { platform: 'android', totalGB: 11, freeGB: 4.3 },
  { platform: 'ios', totalGB: 4, freeGB: 1.1 },
  { platform: 'ios', totalGB: 6, freeGB: 2.2 },
  { platform: 'ios', totalGB: 11, freeGB: 4.8 },
])('a $totalGB GB $platform phone with its usual free memory: a pick is what the load gate admits', async ({ platform, totalGB, freeGB }) => {
  jest.resetModules();
  const { setDeviceMemory, resetDeviceMemory } = require('../../harness/deviceMemory');
  await setDeviceMemory({ platform, totalGB, availGB: freeGB });
  const { imageModelFitsPhone, imageModelNeedMB } = require('../../../src/services/imageModelMemory');
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  const backends = platform === 'ios' ? ['coreml', 'sd'] : ['mnn', 'qnn', 'sd'];
  for (const backend of backends) {
    for (const size of [0.3e9, 1.05e9, PACK_BYTES, 2.8e9, 5.3e9]) {
      const model = { size, backend };
      const { fits } = await modelResidencyManager.makeRoomFor({ key: 'image', type: 'image', modelId: `m${size}`, sizeMB: imageModelNeedMB(model), dirtyMemory: true });
      expect({ backend, size, fits: imageModelFitsPhone(model) }).toEqual({ backend, size, fits });
    }
  }
  resetDeviceMemory();
});

it('Auto Setup on a 7 GB phone sets up everything but a picture model, and says why', async () => {
  installNativeBoundary({ fs: true, deviceHardware: 'mt6989', ram: { platform: 'android', totalBytes: 7 * GB, availBytes: 2.5 * GB } });
  server.restore();
  server = serveHfImageCatalog(CATALOG);
  // Jest's React Native always selects the iOS value; this phone is Android.
  const { Platform } = require('react-native');
  Platform.select = (choices: Record<string, unknown>) => choices.android ?? choices.default;
  const React = require('react');
  const { render, fireEvent } = requireRTL();
  const { AutoSetupScreen } = require('../../../src/screens/AutoSetupScreen');
  const navigation = { push() {}, replace() {}, canGoBack: () => false };
  const view = render(React.createElement(AutoSetupScreen, { navigation }));

  fireEvent.press(await view.findByTestId('auto-setup-choose-another', {}, { timeout: 5000 }));
  const heading = await view.findByTestId('auto-setup-plan-heading-lean', {}, { timeout: 5000 });
  if (!heading.props.accessibilityState?.expanded) fireEvent.press(heading);
  expect(view.getByTestId('auto-setup-choice-text')).toBeTruthy();
  expect(view.getByTestId('auto-setup-choice-stt')).toBeTruthy();
  expect(view.queryByTestId('auto-setup-choice-image')).toBeNull();
  expect(view.getByText("This phone usually doesn't have enough free memory to make pictures.")).toBeTruthy();
});

/** The non-flagship NPU packs in xororz/sd-qnn and the packs in xororz/sd-mnn, at their real sizes. */
const REAL_PACKS = {
  qnn: Object.entries({
    AnythingV5: 995100213, AbsoluteReality: 993451663, NaiAnimeV2: 989892898, QteaMix: 995347176, ChilloutMix: 1007485231,
    DreamShaperV8: 1154529244, MeinaMixV12: 1156786441, RealisianV6: 1166389677,
  }).map(([name, bytes]) => lfsFile(`${name}_qnn2.28_min.zip`, bytes)),
  mnn: Object.entries({
    AnythingV5: 1191044427, AbsoluteReality: 1190041452, ChilloutMix: 1203917293, CuteYukiMix: 1188112898, QteaMix: 1191096924,
  }).map(([name, bytes]) => lfsFile(`${name}.zip`, bytes)),
};

const MB = 1024 * 1024;

// Total and free memory read on real phones with no chat model loaded (Firebase Test Lab, 29 Dec 2026). On the
// 6 GB phones Android closed the test app when it drew anyway, so the refusal protects people. The Galaxy S21
// showed Realisian V6 as its Best pick and then refused it.
it.each([
  { phone: 'Galaxy S20 FE', soc: 'SM8250', totalMB: 5628, freeMB: 1926, picksSome: false },
  { phone: 'OnePlus Nord CE 2 Lite', soc: 'SM6375', totalMB: 5391, freeMB: 1955, picksSome: false },
  { phone: 'Galaxy A52s', soc: 'SM7325', totalMB: 5371, freeMB: 2288, picksSome: false },
  // At 2,962 MB really free, Android closed the app on this phone's first picture.
  { phone: 'Galaxy S21', soc: 'SM8350', totalMB: 7363, freeMB: 2962, picksSome: false },
  { phone: 'Galaxy S21', soc: 'SM8350', totalMB: 7363, freeMB: 3447, picksSome: true },
  { phone: 'Galaxy S21', soc: 'SM8350', totalMB: 7363, freeMB: 3461, picksSome: true },
  { phone: 'Galaxy S21', soc: 'SM8350', totalMB: 7363, freeMB: 3549, picksSome: true },
])('$phone ($totalMB MB, $freeMB MB free): every recommended model passes the load gate', async ({ soc, totalMB, freeMB, picksSome }) => {
  installNativeBoundary({ fs: true, deviceHardware: 'qcom', socModel: soc, ram: { platform: 'android', totalBytes: totalMB * MB, availBytes: freeMB * MB } });
  server.restore();
  server = serveHfImageCatalog(REAL_PACKS);
  const React = require('react');
  const { render, fireEvent, waitFor, within } = requireRTL();
  const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
  const { fetchAvailableModels } = require('../../../src/services/huggingFaceModelBrowser');
  const { imageModelNeedMB } = require('../../../src/services/imageModelMemory');
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  const admits = async (model: { id: string; size: number; backend: string }): Promise<boolean> =>
    (await modelResidencyManager.makeRoomFor({ key: 'image', type: 'image', modelId: model.id, sizeMB: imageModelNeedMB(model), dirtyMemory: true })).fits;
  const catalog: { id: string; displayName: string; size: number; backend: string }[] = await fetchAvailableModels(true);
  expect(catalog).toHaveLength(REAL_PACKS.qnn.length + REAL_PACKS.mnn.length);
  const named = (name: string, backend: string) => catalog.find(model => model.displayName.startsWith(name) && model.backend === backend)!;
  expect(await admits(named('Realisian V6', 'qnn'))).toBe(false);
  expect(await admits(named('Absolute Reality', 'mnn'))).toBe(false);
  expect(await admits(named('Absolute Reality', 'qnn'))).toBe(picksSome);

  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const view = render(React.createElement(ModelsScreen));
  fireEvent.press(view.getByText('Image'));
  const nothingFits = /usually doesn't have enough free memory to make pictures/;
  await waitFor(() => expect(view.queryByTestId('image-picks') ?? view.queryByText(nothingFits)).not.toBeNull(), { timeout: 5000 });

  // The picks row, and the recommended list under it.
  const row = view.queryByTestId('image-picks');
  const recommended: string[] = [
    ...(row ? within(row).getAllByLabelText(/^Download /) : []),
    ...view.queryAllByTestId(/^image-model-card-\d+$/).flatMap((card: any) => within(card).queryAllByLabelText(/^Download /)),
  ].map((button: any) => button.props.accessibilityLabel.replace(/^Download /, ''));
  expect(recommended.length > 0).toBe(picksSome);
  expect(!!view.queryByText(nothingFits)).toBe(!picksSome);
  expect(recommended.filter(name => name.startsWith('Realisian'))).toEqual([]);
  for (const name of recommended) {
    const model = named(name.replace(/ \(.*$/, ''), 'qnn');
    expect({ name, admitted: await admits(model) }).toEqual({ name, admitted: true });
  }
});
