/**
 * iPhones are offered the picture models they were measured to draw with.
 *
 * SPEC (OGAM user's view): a 4 GB iPhone SE 3 drew 18 of 18 pictures with the normal palettized models, which use
 * about 730 MB on the Neural Engine. The app counted 1.8 GB or more for them, refused, and suggested the "Low RAM"
 * ones, which take more memory and 2 to 3 times as long. Now the measured memory decides (iPhone SE 3 and iPhone 16
 * Pro, 29 Dec 2026), the picks, the download warning and the load check agree, and the "Low RAM" models are still
 * there for whoever wants them. A model nobody measured keeps the estimate by its size.
 *
 * Real ModelsScreen, Auto Setup catalog, memory rule, residency manager and load check. Fakes only at the device
 * boundary: the RAM sensor, the iOS version, the file system and Hugging Face.
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { folder, lfsFile, serveHfImageCatalog, type HfImageCatalog, type HfImageCatalogServer } from '../../harness/hfImageCatalogServer';

const zips = (name: string, split: number, original: number) => [
  lfsFile(`${name}_split_einsum_v2_compiled.zip`, split), lfsFile(`${name}_original_compiled.zip`, original),
];
const FULL = 'apple/coreml-stable-diffusion-v1-5';
/** Sizes near the real zips. */
const CATALOG: HfImageCatalog = { coreml: {
  'apple/coreml-stable-diffusion-v1-5-palettized': zips('coreml-stable-diffusion-v1-5-palettized', 1_040_000_000, 1_040_000_000),
  'apple/coreml-stable-diffusion-2-1-base-palettized': zips('coreml-stable-diffusion-2-1-base-palettized', 1_100_000_000, 1_100_000_000),
  [FULL]: [folder('split_einsum')],
  [`${FULL}/split_einsum`]: [folder('split_einsum/compiled')],
  [`${FULL}/split_einsum/compiled`]: [lfsFile('split_einsum/compiled/Unet.bin', 2_600_000_000)],
} };

let server: HfImageCatalogServer | undefined;
afterEach(() => server?.restore());

async function iphone(totalGB: number, freeGB: number, ios: string) {
  installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: totalGB * GB, availBytes: freeGB * GB } });
  server?.restore();
  server = serveHfImageCatalog(CATALOG);
  Object.defineProperty(require('react-native').Platform, 'Version', { configurable: true, value: ios });
  const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
}

it.each([
  { phone: '4 GB iPhone', totalGB: 3.79, freeGB: 1.1, ios: '26.3', starts: ['SD 1.5 Palettized', 'SD 2.1 Palettized'] },
  { phone: '6 GB iPhone', totalGB: 6, freeGB: 2.2, ios: '26.3', starts: ['SD 1.5 Palettized', 'SD 2.1 Palettized'] },
  { phone: '7 GB iPhone before iOS 26', totalGB: 7, freeGB: 2.8, ios: '18.3', starts: ['SD 1.5 Palettized', 'SD 2.1 Palettized'] },
  // On the graphics chip both need more, and the usual 1 GB stays free. The Low RAM ones were not measured there.
  { phone: '7 GB iPhone on its graphics chip', totalGB: 7, freeGB: 2.8, ios: '26.3', starts: [] },
  { phone: '8 GB iPhone on its graphics chip, 3.6 GB free', totalGB: 7.5, freeGB: 3.6, ios: '26.3', starts: ['SD 1.5 Palettized', 'SD 1.5 Palettized (Low RAM)', 'SD 2.1 Palettized (Low RAM)'] },
  { phone: '8 GB iPhone on its graphics chip, 4 GB free', totalGB: 7.5, freeGB: 4, ios: '26.3', starts: ['SD 1.5 Palettized', 'SD 1.5 Palettized (Low RAM)', 'SD 2.1 Palettized', 'SD 2.1 Palettized (Low RAM)'] },
])('$phone ($freeGB GB free): the picks and the load check agree', async ({ totalGB, freeGB, ios, starts }) => {
  await iphone(totalGB, freeGB, ios);
  const { fetchAvailableCoreMLModels } = require('../../../src/services/coreMLModelBrowser');
  const { imageModelFitsPhone } = require('../../../src/services/imageModelMemory');
  const { checkImageModelCanLoad } = require('../../../src/services/activeModelService/loaders');
  const catalog = await fetchAvailableCoreMLModels(true);
  expect(catalog).toHaveLength(5);
  const started: string[] = [];
  for (const model of catalog) {
    const { canLoad } = await checkImageModelCanLoad(model.id, model);
    expect({ name: model.name, fits: imageModelFitsPhone(model) }).toEqual({ name: model.name, fits: canLoad });
    if (canLoad) started.push(model.name);
  }
  expect(started.sort()).toEqual(starts);
});

it('a 4 GB iPhone is recommended the normal models, and can still get the Low RAM ones after being told', async () => {
  await iphone(3.79, 1.1, '26.3');
  const React = require('react');
  const { render, fireEvent, waitFor, within } = requireRTL();
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const { useDownloadStore } = require('../../../src/stores/downloadStore');
  const view = render(React.createElement(ModelsScreen));
  fireEvent.press(view.getByText('Image'));

  const picks = await waitFor(() => view.getByTestId('image-picks'), { timeout: 5000 });
  expect(within(picks).getByText('SD 1.5 Palettized')).toBeTruthy();
  expect(within(picks).getByText('SD 2.1 Palettized')).toBeTruthy();
  expect(view.queryByLabelText(/Low RAM/)).toBeNull();

  fireEvent.press(view.getByTestId('rec-toggle'));
  fireEvent.press(await view.findByLabelText('Download SD 1.5 Palettized (Low RAM)'));
  expect(await view.findByText(/SD 1\.5 Palettized \(Low RAM\) needs about 2\.9 GB of free memory\. This phone usually has about 1\.\d GB\. SD .+ Palettized fits\./)).toBeTruthy();
  expect(Object.keys(useDownloadStore.getState().downloads)).toHaveLength(0);
});

it.each([
  { totalGB: 3.79, freeGB: 1.1, ios: '26.3' },
  { totalGB: 7.5, freeGB: 6, ios: '18.3' },
])('Auto Setup on a $totalGB GB iPhone (iOS $ios) picks a normal model, never a Low RAM one', async ({ totalGB, freeGB, ios }) => {
  await iphone(totalGB, freeGB, ios);
  const { loadAutoSetupCompatibleCatalog } = require('../../../src/services/autoSetupCatalog');
  const names = (await loadAutoSetupCompatibleCatalog()).image.filter((item: any) => item.payload.backend === 'coreml').map((item: any) => item.name);
  expect(names).toEqual(expect.arrayContaining(['SD 1.5 Palettized', 'SD 2.1 Palettized']));
  expect(names.filter((name: string) => /Low RAM/.test(name))).toEqual([]);
});
