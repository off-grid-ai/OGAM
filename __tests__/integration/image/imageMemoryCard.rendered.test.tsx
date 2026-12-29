/**
 * The image memory card offers only what can work, and shows what it is doing.
 *
 * SPEC (OGAM user's view):
 *  - A model this phone can never hold says it is too big for this phone. No "Free memory & retry" (it
 *    could only fail again) and no "Run anyway" (it could only get the app killed). Chat still answers.
 *  - When memory is short only for now, "Free memory & retry" says it is freeing memory, and a second
 *    refusal says what was tried, so the tap never looks like it did nothing. "Run anyway" stays.
 *
 * The REAL ChatScreen, imageGenerationService, load gate, residency manager and ModelFailureCard. Faked:
 * the native engines, the file system and the RAM sensor.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { GB } from '../../harness/nativeBoundary';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

async function chatOnPhoneWith(totalBytes: number, availBytes: number) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' }); // room for the chat model
  h.render();
  await h.placeImageModel({ backend: 'mnn' });
  await h.cycleImageMode();
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
  h.boundary.setRam({ platform: 'android', totalBytes, availBytes });
  await require('../../../src/services/hardware').hardwareService.refreshMemoryInfo();
  return h;
}

it('a model the phone can never hold: says so, with no button that could only fail', async () => {
  const h = await chatOnPhoneWith(4 * GB, 2 * GB);

  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();

  expect(await h.view!.findByText('Image model: Too big for this phone')).toBeTruthy();
  expect(h.view!.queryByTestId('model-failure-retry-image')).toBeNull();
  expect(h.view!.queryByTestId('model-failure-load-anyway-image')).toBeNull();
  expect(h.boundary.diffusion.module.loadModel).not.toHaveBeenCalled();
  expect(h.view!.getByTestId('model-failure-dismiss-image')).toBeTruthy();
});

it('memory short for now: the retry shows its work, then says what it tried, and Run anyway stays', async () => {
  const h = await chatOnPhoneWith(12 * GB, 0.4 * GB);

  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();
  h.rtl.fireEvent.press(await h.view!.findByTestId('model-failure-retry-image'));

  expect(await h.view!.findByText(/Freeing memory/)).toBeTruthy();
  expect(h.view!.queryByTestId('model-failure-image')).toBeNull();

  await h.rtl.waitFor(() => expect(h.view!.queryByText(/Freeing memory/)).toBeNull(), { timeout: 5000 });
  await h.openMediaSheet();
  expect(await h.view!.findByText(/Still not enough memory for/, {}, { timeout: 5000 })).toBeTruthy();
  expect(h.view!.getByTestId('model-failure-load-anyway-image')).toBeTruthy();
});

it('memory freed by then: the retry makes the picture', async () => {
  const h = await chatOnPhoneWith(12 * GB, 0.4 * GB);
  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();
  const retry = await h.view!.findByTestId('model-failure-retry-image');

  h.boundary.setRam({ platform: 'android', totalBytes: 12 * GB, availBytes: 9 * GB });
  h.rtl.fireEvent.press(retry);

  await h.rtl.waitFor(() => expect(h.boundary.diffusion.calls.generateImage.length).toBe(1), { timeout: 5000 });
  expect(h.view!.queryByTestId('model-failure-image')).toBeNull();
});

it('says why under the question, and one tap opens its ways on', async () => {
  const h = await chatOnPhoneWith(12 * GB, 0.4 * GB);
  await h.tapSend('a fox in the snow');

  // The reason sits where the picture would have been, not only behind the header's icon.
  expect(await h.view!.findByTestId('unanswered-media-failure', {}, { timeout: 5000 })).toHaveTextContent(/Not enough memory/);
  expect(h.view!.getByTestId('unanswered-retry')).toBeTruthy();

  h.rtl.fireEvent.press(h.view!.getByTestId('unanswered-media-options'));
  expect(await h.view!.findByTestId('model-failure-retry-image')).toBeTruthy();
  expect(h.view!.getByTestId('model-failure-load-anyway-image')).toBeTruthy();

  // Closed, the question stops saying it, and can still be asked again.
  h.rtl.fireEvent.press(h.view!.getByTestId('model-failure-dismiss-image'));
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('media-jobs-sheet')).toBeNull(), { timeout: 5000 });
  expect(h.view!.queryByTestId('unanswered-media-failure')).toBeNull();
  expect(h.view!.getByTestId('unanswered-retry')).toBeTruthy();
});
