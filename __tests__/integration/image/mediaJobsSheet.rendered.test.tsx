/**
 * While a picture is made, the chat header shows a media icon and nothing stacks above the message box (Mac,
 * 2026-12-29: "I don't want the card ... stacked above the chat input box"). The icon opens a sheet with the picture in
 * progress, Cancel, what failed, and the way to the Gallery. The finished picture still lands in the chat.
 *
 * The real chat screen on real navigation; only the native engines and the device are faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

async function drawing(prompt = 'a red bicycle'): Promise<Harness> {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  h.render();
  await h.placeImageModel();
  await h.cycleImageMode();
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull());
  h.boundary.diffusion.holdNextGeneration();
  await h.tapSend(prompt);
  await h.rtl.waitFor(() => expect(h.boundary.diffusion.generationHeld()).toBe(true));
  return h;
}

/** Everything the chat shows between its messages and the message box. */
function stackedAboveTheBox(h: Harness): string[] {
  const list = h.view!.getByTestId('chat-message-list');
  let node = list;
  const holds = (n: typeof list, id: string) => n.findAll((c: any) => c.props?.testID === id).length > 0;
  while (node.parent && !holds(node, 'chat-input')) node = node.parent;
  const parts = node.children.filter((c): c is typeof list => typeof c !== 'string');
  const from = parts.findIndex(c => holds(c, 'chat-message-list') || c.props?.testID === 'chat-message-list');
  const to = parts.findIndex(c => holds(c, 'chat-input'));
  return parts.slice(from + 1, to).flatMap(c => c.findAll((n: any) => typeof n.type === 'string' && n.props?.testID).map((n: any) => String(n.props.testID)));
}

it('the icon comes with the picture, nothing stacks above the message box, and the picture lands in the chat', async () => {
  const h = await drawing();
  const view = h.view!;
  await h.rtl.waitFor(() => expect(view.queryByTestId('media-jobs-icon')).not.toBeNull());
  expect(view.queryByText('Generating Image')).toBeNull();
  expect(stackedAboveTheBox(h)).toEqual([]);

  await h.openMediaSheet();
  expect(view.getByText('Generating Image')).toBeTruthy();
  expect(view.getByTestId('image-job-prompt')).toHaveTextContent('a red bicycle');

  await h.rtl.act(async () => { h.boundary.diffusion.releaseGeneration(); });
  await h.rtl.waitFor(() => expect(view.queryByTestId('generated-image')).not.toBeNull());
  await h.rtl.waitFor(() => {
    expect(view.queryByTestId('media-jobs-icon')).toBeNull();
    expect(view.queryByTestId('media-jobs-sheet')).toBeNull();
  }, { timeout: 5000 });
});

it('the chat shows its three-dot loader until the picture is there, beside the icon in the header', async () => {
  const h = await drawing();
  const view = h.view!;
  const inChat = () => h.rtl.within(view.getByTestId('chat-message-list'));
  await h.rtl.waitFor(() => expect(inChat().queryByTestId('thinking-indicator')).not.toBeNull());
  expect(view.queryByTestId('media-jobs-icon')).not.toBeNull();
  expect(stackedAboveTheBox(h)).toEqual([]);

  await h.rtl.act(async () => { h.boundary.diffusion.releaseGeneration(); });
  await h.rtl.waitFor(() => expect(view.queryByTestId('generated-image')).not.toBeNull());
  await h.rtl.waitFor(() => expect(inChat().queryByTestId('thinking-indicator')).toBeNull());
});

it('Cancel takes the loader out of the chat', async () => {
  const h = await drawing();
  const inChat = () => h.rtl.within(h.view!.getByTestId('chat-message-list'));
  await h.rtl.waitFor(() => expect(inChat().queryByTestId('thinking-indicator')).not.toBeNull());
  await h.openMediaSheet();
  h.rtl.fireEvent.press(h.view!.getByTestId('image-job-cancel'));
  await h.rtl.waitFor(() => expect(inChat().queryByTestId('thinking-indicator')).toBeNull());
});

it('Cancel in the sheet stops the picture', async () => {
  const h = await drawing();
  await h.openMediaSheet();
  h.rtl.fireEvent.press(h.view!.getByTestId('image-job-cancel'));
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('media-jobs-icon')).toBeNull());
  expect(h.boundary.diffusion.module.cancelGeneration).toHaveBeenCalled();
  // The chat says why there is no picture, not only "Try again".
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('unanswered-stopped')).toHaveTextContent(/stopped/i));
  expect(h.view!.getByTestId('unanswered-retry')).toBeTruthy();
  expect(h.view!.queryByTestId('generated-image')).toBeNull();
});

it('"See gallery" opens the Gallery, where the picture goes on', async () => {
  const h = await drawing();
  await h.openMediaSheet();
  h.rtl.fireEvent.press(h.view!.getByTestId('media-jobs-gallery'));
  expect(await h.view!.findByLabelText('Stop image generation', {}, { timeout: 5000 })).toBeTruthy();
});

it('a failure turns the icon into a warning until it is looked at, and Retry draws again', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  const view = h.render();
  await h.placeImageModel();
  await h.cycleImageMode();
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(new Error('The engine stopped'));
  await h.tapSend('a red bicycle');
  await h.rtl.waitFor(() => expect(view.getByTestId('media-jobs-icon').props.accessibilityLabel).toBe('A picture or video needs your attention'));
  expect(view.queryByTestId('model-failure-image')).toBeNull(); // not above the message box
  expect(stackedAboveTheBox(h)).toEqual([]);

  await h.openMediaSheet();
  expect(view.getByTestId('model-failure-image')).toBeTruthy();
  expect(view.getByTestId('media-jobs-icon').props.accessibilityLabel).not.toBe('A picture or video needs your attention');

  h.boundary.diffusion.holdNextGeneration();
  h.rtl.fireEvent.press(view.getByTestId('model-failure-retry-image'));
  await h.rtl.waitFor(() => expect(view.queryByTestId('image-job')).not.toBeNull());
  expect(view.queryByTestId('model-failure-image')).toBeNull();
});

it('the same failure coming back after a retry turns the icon into a warning again', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  const view = h.render();
  const warning = 'A picture or video needs your attention';
  await h.placeImageModel();
  await h.cycleImageMode();
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(new Error('The engine stopped'));
  await h.tapSend('a red bicycle');
  await h.openMediaSheet();
  await h.rtl.waitFor(() => expect(view.getByTestId('media-jobs-icon').props.accessibilityLabel).not.toBe(warning));

  // Retry, and close the sheet while it draws. It fails the same way.
  let fail: ((why: Error) => void) | undefined;
  h.boundary.diffusion.module.generateImage.mockImplementationOnce(() => new Promise((_done, reject) => { fail = reject; }));
  h.rtl.fireEvent.press(view.getByTestId('model-failure-retry-image'));
  await h.rtl.waitFor(() => expect(fail).toBeDefined());
  h.rtl.fireEvent.press(view.getByText('Done'));
  await h.rtl.waitFor(() => expect(view.queryByTestId('media-jobs-sheet')).toBeNull());
  await h.rtl.act(async () => { fail!(new Error('The engine stopped')); });
  await h.rtl.waitFor(() => expect(view.getByTestId('media-jobs-icon').props.accessibilityLabel).toBe(warning));
});

it('the message box shows Stop while the picture is made, and a tap on it stops the picture', async () => {
  const h = await drawing();
  const view = h.view!;
  await h.rtl.waitFor(() => expect(view.queryByTestId('stop-button')).not.toBeNull());

  // The guard against a double tap on Send ignores a Stop in the first moment.
  await h.rtl.act(async () => { await h.settle(1200); });
  await h.rtl.act(async () => { h.rtl.fireEvent.press(view.getByTestId('stop-button')); });
  await h.rtl.waitFor(() => {
    expect(view.queryByTestId('stop-button')).toBeNull();
    expect(view.queryByTestId('media-jobs-icon')).toBeNull();
  }, { timeout: 5000 });
  expect(view.queryByTestId('generated-image')).toBeNull();
});

it('a picture being made in another chat does not put Stop in this one', async () => {
  const h = await drawing();
  const view = h.view!;
  await h.rtl.waitFor(() => expect(view.queryByTestId('stop-button')).not.toBeNull());
  const { useChatStore } = require('../../../src/stores/chatStore');
  const drawingIn = useChatStore.getState().activeConversationId;
  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(useChatStore.getState().createConversation('m')); });
  await h.rtl.waitFor(() => expect(view.queryByTestId('stop-button')).toBeNull());
  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(drawingIn); });
  await h.rtl.waitFor(() => expect(view.queryByTestId('stop-button')).not.toBeNull());
  await h.rtl.act(async () => { h.boundary.diffusion.releaseGeneration(); });
});

it('a finished answer in one chat does not look as if it is being written while another chat makes a picture', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
  h.render();
  const view = h.view!;
  const { useChatStore } = require('../../../src/stores/chatStore');
  await h.send('Name a planet', { content: 'Mars.' } as never);
  await h.rtl.waitFor(() => expect(view.queryByTestId('stop-button')).toBeNull());
  const answered = useChatStore.getState().activeConversationId;
  // The question and its answer each have a menu; an answer still being written has none.
  const menu = () => h.rtl.within(view.getByTestId('chat-message-list')).queryAllByLabelText('Message actions').length;
  await h.rtl.waitFor(() => expect(menu()).toBe(2));

  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(useChatStore.getState().createConversation('m')); });
  await h.placeImageModel();
  await h.cycleImageMode();
  await h.rtl.waitFor(() => expect(view.queryByTestId('image-mode-force-badge')).not.toBeNull());
  h.boundary.diffusion.holdNextGeneration();
  await h.tapSend('a red bicycle');
  await h.rtl.waitFor(() => expect(h.boundary.diffusion.generationHeld()).toBe(true));

  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(answered); });
  await h.rtl.waitFor(() => expect(menu()).toBe(2));
  await h.rtl.act(async () => { h.boundary.diffusion.releaseGeneration(); });
});
