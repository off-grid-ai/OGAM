/**
 * The app never recommends an image model it then refuses to load.
 *
 * SPEC (OGAM user's view): Google Play rejected 0.0.130 on a 4 GB phone. Its Image tab offered Chillout
 * Mix and Qtea Mix as best fits by their 1.1 GB files, then refused each one, because running it needs
 * about 2.6 GB. On a phone that cannot hold a model, the Image tab does not pick it, its card says how
 * much memory it needs and cannot be downloaded, and the tab says plainly that nothing fits. A phone
 * that can hold it is still offered it.
 *
 * Real ModelsScreen, recommendation, memory rule and residency manager. Fakes only at the device
 * boundary: the RAM sensor, the SoC, the file system and Hugging Face.
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';
import { lfsFile, serveHfImageCatalog, type HfImageCatalogServer } from '../../harness/hfImageCatalogServer';

/** The packs in xororz/sd-mnn the reviewer tried, at their real size. */
const PACK_BYTES = 1_120_000_000;
const CATALOG = { mnn: ['ChilloutMix.zip', 'QteaMix.zip', 'AnythingV5.zip', 'AbsoluteReality.zip'].map(name => lfsFile(name, PACK_BYTES)) };

let server: HfImageCatalogServer;
beforeEach(() => { server = serveHfImageCatalog(CATALOG); });
afterEach(() => server.restore());

async function openImageTab(totalGB: number) {
  installNativeBoundary({ fs: true, deviceHardware: 'mt6989', ram: { platform: 'android', totalBytes: totalGB * GB, availBytes: totalGB * 0.5 * GB } });
  server.restore();
  server = serveHfImageCatalog(CATALOG);
  const React = require('react');
  const { render, fireEvent } = requireRTL();
  const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  const view = render(React.createElement(ModelsScreen));
  fireEvent.press(view.getByText('Image'));
  return view;
}

it('a 4 GB phone is offered none of them, and the tab says why', async () => {
  const view = await openImageTab(3.8);
  const { waitFor, fireEvent } = requireRTL();

  await waitFor(() => expect(view.getByText(/enough free memory to make pictures/)).toBeTruthy(), { timeout: 5000 });
  expect(view.queryByTestId('image-picks')).toBeNull();
  expect(view.queryByText(/Chillout Mix/)).toBeNull();

  // Everything is still there to look at; none of it can be downloaded.
  fireEvent.press(view.getByTestId('rec-toggle'));
  await waitFor(() => expect(view.getByText(/Chillout Mix/)).toBeTruthy());
  expect(view.getAllByText(/Needs about 2\.6 GB of memory/).length).toBeGreaterThan(0);
  expect(view.getByLabelText('Download Chillout Mix (GPU)')).toBeDisabled();
});

it('an 8 GB phone is still offered them', async () => {
  const view = await openImageTab(7.5);
  const { waitFor } = requireRTL();

  await waitFor(() => expect(view.getByTestId('image-picks')).toBeTruthy(), { timeout: 5000 });
  expect(view.queryByText(/enough free memory to make pictures/)).toBeNull();
});

it.each([3.8, 5.6, 7.5, 11.2])('on a %s GB phone, a model counts as a fit only if the load gate admits it once memory is free', async totalGB => {
  jest.resetModules();
  const { setDeviceMemory, resetDeviceMemory } = require('../../harness/deviceMemory');
  await setDeviceMemory({ platform: 'android', totalGB, availGB: totalGB });
  const { imageModelFitsPhone, imageModelNeedMB } = require('../../../src/services/imageModelMemory');
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  for (const size of [0.5e9, PACK_BYTES, 2e9, 4e9]) {
    const model = { size, backend: 'mnn' };
    const { fits } = await modelResidencyManager.makeRoomFor({ key: 'image', type: 'image', modelId: `m${size}`, sizeMB: imageModelNeedMB(model), dirtyMemory: true });
    expect({ size, fits: imageModelFitsPhone(model) }).toEqual({ size, fits });
  }
  resetDeviceMemory();
});
