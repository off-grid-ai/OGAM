/**
 * Continue a clip from where it ended, on the paired computer.
 *
 * SPEC (OGAM user's view): under a clip in chat, Extend makes the next clip start from this one's
 * last frame. Once my computer has a model that can start from a picture, Extend asks what happens
 * next, then sends that frame (the app's own picture, not a photo of a person) with my words, and the
 * next clip lands in the chat.
 *
 * The real App runs, as a phone build with its film composer (which reads a clip's last frame).
 * Device boundaries only: the llama.rn engine, the disk, the RAM sensor, the native film composer
 * and Desktop's gateway at `fetch`.
 */
jest.unmock('@react-navigation/native');

import { closeStudioApp, launchStudioApp, makeClipInChat } from '../../harness/videoStudioApp';

afterEach(() => closeStudioApp(), 90_000);

const LIGHT = 'off-grid-ai/Wan2.2-TI2V-5B-GGUF-Q4';
const CLIP = 'a red fox trotting through fresh snow';

/** With the keyboard up, React Native gives the first tap to any scroll view around the button that does not
 *  let taps through, a list behind the sheet included: what it finds here would eat that tap. */
function takesTheFirstTap(button: { parent: unknown }): string[] {
  const found: string[] = [];
  type Node = { parent: Node | null; props: Record<string, unknown>; type: unknown };
  for (let node = button.parent as Node | null; node; node = node.parent) {
    // The native view only: the app's own ScrollView sets the rule one level down.
    const name = typeof node.type === 'string' ? node.type : '';
    if (/ScrollView$/.test(name) && !['handled', 'always'].includes(node.props.keyboardShouldPersistTaps as string)) found.push(name);
  }
  return found;
}

it('Extend asks what happens next, sends the clip\'s last frame with those words, and the next clip lands', async () => {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  const { view, rtl } = app;
  await makeClipInChat(app, CLIP);
  app.models.install(LIGHT);
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  app.stories.hold();
  rtl.fireEvent.press(await view.findByTestId('start-picture-use', {}, { timeout: 10_000 }));
  // "Extend on your computer" carries on by itself once the computer switched: it asks what happens next.
  rtl.fireEvent.changeText(await view.findByTestId('extend-prompt', {}, { timeout: 15_000 }), 'the fox leaps over a log');
  expect(app.stories.submissions).toHaveLength(0);
  rtl.fireEvent.press(view.getByTestId('extend-go'));
  await rtl.waitFor(() => expect(app.stories.submissions).toHaveLength(1), { timeout: 15_000 });
  const sent = app.stories.submissions[0] as {
    consent: boolean;
    init_images: Record<string, string>;
    story: { shots: Array<{ prompt: string; start: string; initImageSource?: string }> };
  };
  expect(Object.values(sent.init_images)).toHaveLength(1);
  expect(Object.values(sent.init_images)[0]).toMatch(/^data:image\/png;base64,/);
  expect(sent.story.shots[0]).toMatchObject({ start: 'continue', initImageSource: 'generated' });
  expect(sent.story.shots[0].prompt).toContain(CLIP);
  expect(sent.story.shots[0].prompt).toContain('the fox leaps over a log');
  // It is being made for this chat, so the message box has Stop, as for any clip. Its card shows how far it is.
  expect(view.queryByTestId('stop-button')).not.toBeNull();
  expect(rtl.within(view.getByTestId('chat-message-list')).queryByTestId('thinking-indicator')).toBeNull();

  // It is named after its source and its place in line, not the source's words run into the next ones.
  const { useStudioStore } = require('../../../pro/video/studio/studioStore');
  const titles = () => (Object.values(useStudioStore.getState().stories) as Array<{ title: string }>).map(story => story.title);
  expect(titles()).toContain(`${CLIP} · 2`);
  expect(await view.findByText(`${CLIP} · 2`)).toBeTruthy();
  expect(titles().some((title: string) => title.includes('the fox leaps'))).toBe(false);

  app.stories.release();
  // The next clip is ready in the chat, with its own Extend under it.
  expect(view.getAllByTestId('video-continue')).toHaveLength(1);
  await rtl.waitFor(() => expect(view.getAllByTestId('video-continue')).toHaveLength(2), { timeout: 30_000 });
  await rtl.waitFor(() => expect(view.queryByTestId('stop-button')).toBeNull());

  // Extend the first clip again: the next place in line, never a second "· 2".
  rtl.fireEvent.press(view.getAllByTestId('video-continue')[0]);
  rtl.fireEvent.press(await view.findByTestId('extend-go', {}, { timeout: 10_000 }));
  await rtl.waitFor(() => expect(app.stories.submissions).toHaveLength(2), { timeout: 15_000 });
  expect(titles()).toContain(`${CLIP} · 3`);
}, 90_000);

it('Extend uses a model on this phone that starts from a picture with no question, when the computer has none', async () => {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  const { view, rtl } = app;
  await makeClipInChat(app, CLIP);
  // What a finished download leaves on the phone: Wan 2.2 Turbo, installed but not the model in use.
  const { CATALOG } = require('@offgrid/models');
  const turbo = CATALOG.find((model: { id: string }) => model.id === 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF');
  const { useAppStore } = require('../../../src/stores');
  rtl.act(() => {
    useAppStore.setState({ downloadedVideoModels: [...useAppStore.getState().downloadedVideoModels, turbo] });
  });
  const before = useAppStore.getState().activeVideoModelId;
  // Extend is on: it asks what happens next straight away, with no sheet to pick a model it already has.
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  rtl.fireEvent.changeText(await view.findByTestId('extend-prompt', {}, { timeout: 10_000 }), 'the fox leaps over a log');
  expect(view.queryByTestId('start-picture-sheet')).toBeNull();
  expect(useAppStore.getState().activeVideoModelId).toBe(before);
  rtl.fireEvent.press(view.getByTestId('extend-go'));
  // The clip renders on this phone with the model that starts from a picture.
  await rtl.waitFor(() => expect(useAppStore.getState().activeVideoModelId).toBe(turbo.id), { timeout: 10_000 });
  expect(app.stories.submissions).toHaveLength(0);
}, 90_000);

it('Extend keeps the clip\'s own shape, whatever shape was chosen last', async () => {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  const { view, rtl } = app;
  const { useStudioStore } = require('../../../pro/video/studio/studioStore');
  useStudioStore.getState().setFormat('landscape');
  await makeClipInChat(app, CLIP);
  useStudioStore.getState().setFormat('portrait');
  app.models.install(LIGHT);
  app.stories.hold();
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  rtl.fireEvent.press(await view.findByTestId('start-picture-use', {}, { timeout: 10_000 }));
  rtl.fireEvent.press(await view.findByTestId('extend-go', {}, { timeout: 15_000 }));
  await rtl.waitFor(() => expect(app.stories.submissions).toHaveLength(1), { timeout: 15_000 });

  const next = (Object.values(useStudioStore.getState().stories) as Array<{ title: string; format: string }>)
    .find(story => story.title === `${CLIP} · 2`);
  expect(next?.format).toBe('landscape');
  expect(app.stories.submissions[0]).toMatchObject({ story: { format: 'landscape' } });
  app.stories.release();
}, 90_000);

it('Try again on a stopped Extend works after an app update took its start picture', async () => {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  const { view, rtl } = app;
  await makeClipInChat(app, CLIP);
  app.models.install(LIGHT);
  app.stories.hold();
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  rtl.fireEvent.press(await view.findByTestId('start-picture-use', {}, { timeout: 10_000 }));
  rtl.fireEvent.press(await view.findByTestId('extend-go', {}, { timeout: 15_000 }));
  await rtl.waitFor(() => expect(app.stories.submissions).toHaveLength(1), { timeout: 15_000 });
  const { useStudioStore } = require('../../../pro/video/studio/studioStore');
  const RNFS = require('react-native-fs');
  type Saved = { id: string; title: string; state: string; shots: Array<{ id: string; initImagePath: string }> };
  const extended = () => (Object.values(useStudioStore.getState().stories) as Saved[]).find(story => story.title === `${CLIP} · 2`)!;
  rtl.fireEvent.press(rtl.within(view.getAllByTestId('film-card').pop()!).getAllByRole('button')[0]);
  const stopThenUpdateTheApp = async () => {
    rtl.fireEvent.press(await view.findByTestId('making-stop', {}, { timeout: 10_000 }));
    await view.findByTestId('making-retry', {}, { timeout: 10_000 });
    // Caches moved or emptied: the saved address leads nowhere.
    await RNFS.unlink(extended().shots[0].initImagePath);
  };
  await stopThenUpdateTheApp();
  rtl.fireEvent.press(view.getByTestId('making-retry'));
  await rtl.waitFor(() => expect(app.stories.submissions).toHaveLength(2), { timeout: 15_000 });
  const again = app.stories.submissions[1] as { init_images: Record<string, string>; story: { shots: Array<{ start: string }> } };
  expect(Object.values(again.init_images)).toHaveLength(1);
  expect(again.story.shots[0].start).toBe('continue');

  // One saved by an older version knows only the address: it says what happened, with no address on screen.
  await stopThenUpdateTheApp();
  rtl.act(() => useStudioStore.getState().patchShot(extended().id, extended().shots[0].id, { startsAfterClipId: undefined }));
  rtl.fireEvent.press(view.getByTestId('making-retry'));
  // Waits on the page, not on the store: a wait that ends on the store alone can leave the page undrawn on a slow machine.
  await rtl.waitFor(() => expect(view.getByTestId('making-stage')).toHaveTextContent('The picture this video starts from is gone. Start again from the clip or the photo.'), { timeout: 15_000 });
  expect(extended().state).toBe('failed');
  expect(view.getByTestId('making-retry')).toBeTruthy();
  expect(app.stories.submissions).toHaveLength(2);
  app.stories.release();
}, 90_000);

it('the first tap on Extend counts while the keyboard is up, in the chat and in Your videos', async () => {
  const app = await launchStudioApp(undefined, { phoneEngine: true });
  const { view, rtl } = app;
  await makeClipInChat(app, CLIP);
  app.models.install(LIGHT);
  rtl.fireEvent.press(await view.findByTestId('video-continue'));
  rtl.fireEvent.press(await view.findByTestId('start-picture-use', {}, { timeout: 10_000 }));
  expect(takesTheFirstTap(await view.findByTestId('extend-go', {}, { timeout: 15_000 }))).toEqual([]);
  rtl.fireEvent(view.getByTestId('extend-sheet'), 'requestClose');

  rtl.fireEvent.press(view.getAllByLabelText('Back').pop()!);
  rtl.fireEvent.press(await view.findByTestId('home-gallery-card', {}, { timeout: 10_000 }));
  rtl.fireEvent.press(await view.findByTestId('gallery-tab-videos'));
  rtl.fireEvent.press(await view.findByTestId('gallery-open-video-library', {}, { timeout: 10_000 }));
  const grid = await view.findByTestId('library-grid', {}, { timeout: 10_000 });
  rtl.fireEvent.press(rtl.within(grid).getAllByTestId(/^more-library-item-/)[0]);
  rtl.fireEvent.press(await view.findByTestId(/^sheet-card-library-item-.*-continue$/, {}, { timeout: 10_000 }));
  const inLibrary = await rtl.waitFor(() => rtl.within(grid).getByTestId('extend-go'), { timeout: 10_000 });
  expect(takesTheFirstTap(inLibrary)).toEqual([]);
}, 90_000);
