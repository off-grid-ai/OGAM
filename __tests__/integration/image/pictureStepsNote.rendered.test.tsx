/**
 * An update moves a saved 50 picture steps to 28 (pictureStepsDefault.test). The person is told once, the first time they
 * open the media sheet on a picture after it, with a way back; nobody else hears of it.
 *
 * The real app on real navigation: the chat, the store and its saved state, the settings screen. Only the native engines
 * and the device storage are faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

const STORE = 'local-llm-app-storage';
const NOTE = /Pictures now take 28 steps instead of 50/;

/** A chat with a picture model, opened by an app whose saved settings were these; `change` null: nothing saved before. */
async function chatAfterUpdate(change: Record<string, unknown> | null, model?: Record<string, unknown>) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  const { useAppStore, waitForAppStateSaved } = require('../../../src/stores/appStore');
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  h.render();
  if (change) {
    await waitForAppStateSaved();
    const saved = JSON.parse(await AsyncStorage.getItem(STORE));
    delete saved.state.settings.imageStepsMoved; // 0.0.136 did not have it
    Object.assign(saved.state.settings, change);
    await AsyncStorage.setItem(STORE, JSON.stringify(saved));
    await h.rtl.act(async () => { await useAppStore.persist.rehydrate(); });
  }
  await h.placeImageModel();
  if (model) h.rtl.act(() => useAppStore.setState((s: any) => ({ downloadedImageModels: s.downloadedImageModels.map((m: any) => ({ ...m, ...model })) })));
  return { h, useAppStore, waitForAppStateSaved };
}

/** A picture in progress, with its sheet open. */
async function openSheetOnAPicture(h: Awaited<ReturnType<typeof setupChatScreen>>) {
  await h.cycleImageMode();
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull());
  h.boundary.diffusion.holdNextGeneration();
  await h.tapSend('a dragon');
  await h.rtl.waitFor(() => expect(h.boundary.diffusion.generationHeld()).toBe(true));
  expect(h.view!.queryByText(NOTE)).toBeNull(); // nothing above the message box: it waits in the sheet
  await h.openMediaSheet();
}

it('a saved 50 that moved is told once, and "Change it" opens the steps setting', async () => {
  const { h, useAppStore, waitForAppStateSaved } = await chatAfterUpdate({ imageSteps: 50 });
  await openSheetOnAPicture(h);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(NOTE)).not.toBeNull());

  h.rtl.fireEvent.press(h.view!.getByTestId('picture-steps-note-change'));
  await h.rtl.waitFor(() => expect(h.view!.queryByText('Image steps')).not.toBeNull());
  expect(h.view!.queryByText('28')).not.toBeNull();
  expect(h.view!.queryByText(NOTE)).toBeNull();

  // The next launch reads what was saved: told already.
  await waitForAppStateSaved();
  await h.rtl.act(async () => { await useAppStore.persist.rehydrate(); });
  expect(useAppStore.getState().pictureStepsNoteDue).toBe(false);
});

it('the cross puts it away', async () => {
  const { h } = await chatAfterUpdate({ imageSteps: 50 });
  await openSheetOnAPicture(h);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(NOTE)).not.toBeNull());
  h.rtl.fireEvent.press(h.view!.getByTestId('picture-steps-note-dismiss'));
  expect(h.view!.queryByText(NOTE)).toBeNull();
  expect(h.view!.queryByTestId('image-job')).not.toBeNull();
});

it.each([
  ['a fresh install', null, undefined],
  ['someone who picked 35', { imageSteps: 35 }, undefined],
  ['a model that keeps its own steps', { imageSteps: 50 }, { name: 'Realistic Vision Hyper' }],
])('%s is not told', async (_who, change, model) => {
  const { h } = await chatAfterUpdate(change, model);
  await openSheetOnAPicture(h);
  await h.rtl.act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
  expect(h.view!.queryByText(NOTE)).toBeNull();
});
