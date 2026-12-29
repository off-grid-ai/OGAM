/**
 * A saved 50 picture steps is the old default. An update keeps it and recommends 28 once, the first time the person opens
 * the media sheet on a picture; one tap takes it. Nobody else hears of it.
 *
 * The real app on real navigation: the chat, the store and its saved state. Only the native engines
 * and the device storage are faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

const STORE = 'local-llm-app-storage';
const NOTE = /We recommend 28 picture steps instead of your 50/;

/** A chat with a picture model, opened by an app whose saved settings were these; `change` null: nothing saved before. */
async function chatAfterUpdate(change: Record<string, unknown> | null, model?: Record<string, unknown>) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  const { useAppStore, waitForAppStateSaved } = require('../../../src/stores/appStore');
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  h.render();
  if (change) {
    await waitForAppStateSaved();
    const saved = JSON.parse(await AsyncStorage.getItem(STORE));
    delete saved.state.settings.imageStepsChecked; // 0.0.136 did not have it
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

it('a saved 50 stays, 28 is recommended once, and "Use 28 steps" takes it', async () => {
  const { h, useAppStore, waitForAppStateSaved } = await chatAfterUpdate({ imageSteps: 50 });
  await openSheetOnAPicture(h);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(NOTE)).not.toBeNull());

  expect(useAppStore.getState().settings.imageSteps).toBe(50);

  h.rtl.fireEvent.press(h.view!.getByText('Use 28 steps'));
  expect(useAppStore.getState().settings.imageSteps).toBe(28);
  expect(h.view!.queryByText(NOTE)).toBeNull();

  // The next launch reads what was saved: told already.
  await waitForAppStateSaved();
  await h.rtl.act(async () => { await useAppStore.persist.rehydrate(); });
  expect(useAppStore.getState().pictureStepsNoteDue).toBe(false);
});

it('the cross puts it away and keeps the 50', async () => {
  const { h, useAppStore } = await chatAfterUpdate({ imageSteps: 50 });
  await openSheetOnAPicture(h);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(NOTE)).not.toBeNull());
  h.rtl.fireEvent.press(h.view!.getByTestId('picture-steps-note-dismiss'));
  expect(h.view!.queryByText(NOTE)).toBeNull();
  expect(h.view!.queryByTestId('image-job')).not.toBeNull();
  expect(useAppStore.getState().settings.imageSteps).toBe(50);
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
