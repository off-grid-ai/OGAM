/**
 * A failed picture's card belongs to the chat it failed in.
 *
 * Found on emulator-5560 (2026-12-20): "Image not made" in one chat showed in the next image chat
 * while it drew, and stayed under its finished picture. The card read as if the new picture failed.
 *
 * The REAL ChatScreen, imageGenerationService and failure card; only the native diffusion module is
 * faked, rejecting as React Native delivers a native reject.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

const nativeReject = (code: string, message: string) => Object.assign(new Error(message), { code });

it('shows the failure in its own chat only', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
  h.render();
  await h.placeImageModel({ backend: 'mnn' });
  await h.cycleImageMode();
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(
    nativeReject('SERVER_CRASHED', 'The image server stopped while drawing.'),
  );

  await h.tapSend('a fox in the snow');
  await h.openMediaSheet();
  expect(await h.view!.findByText("Image model: Couldn't make the image")).toBeTruthy();

  const { useChatStore } = require('../../../src/stores/chatStore');
  const first = useChatStore.getState().activeConversationId;
  expect(first).toBeTruthy();

  // Another chat: no icon in the header, and the failure is nowhere.
  await h.rtl.act(async () => {
    const other = useChatStore.getState().createConversation('model', 'Another chat');
    useChatStore.getState().setActiveConversation(other);
  });
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('media-jobs-icon')).toBeNull());
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('media-jobs-sheet')).toBeNull(), { timeout: 5000 });
  expect(h.view!.queryByText("Image model: Couldn't make the image")).toBeNull();

  // Back in the chat it failed in: it is still there.
  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(first); });
  await h.openMediaSheet();
  expect(await h.view!.findByText("Image model: Couldn't make the image")).toBeTruthy();
});

it('sits under the picture that failed, not under a question asked after it', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
  h.render();
  await h.placeImageModel({ backend: 'mnn' });
  await h.cycleImageMode();
  await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(
    nativeReject('SERVER_CRASHED', 'The image server stopped while drawing.'),
  );
  await h.tapSend('a fox in the snow');
  // The note under the question says what happened, then why.
  const note = /Couldn't make the image\sThe image server stopped while drawing\./;
  expect(await h.view!.findByText(note)).toBeTruthy();

  // A later question that got no answer (stopped before its first word).
  const { useChatStore } = require('../../../src/stores/chatStore');
  const chat = useChatStore.getState().activeConversationId;
  await h.rtl.act(async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    useChatStore.getState().addMessage(chat, { role: 'user', content: '[test] what do foxes eat?' });
  });
  await h.rtl.waitFor(() => expect(h.view!.queryByText('[test] what do foxes eat?')).not.toBeNull());
  expect(h.view!.queryByText(note)).toBeNull();

  // Trying that picture again, and failing again, is still the first question's failure.
  const { useModelFailureStore } = require('../../../src/stores/modelFailureStore');
  const first = useModelFailureStore.getState().failures[0];
  h.boundary.diffusion.module.generateImage.mockRejectedValueOnce(
    nativeReject('SERVER_CRASHED', 'The image server stopped while drawing.'),
  );
  await h.rtl.act(async () => { await first.onRetry(); });
  const again = useModelFailureStore.getState().failures[0];
  expect(again).not.toBe(first);
  expect(again.title).toBe("Image model: Couldn't make the image");
  expect(h.view!.queryByText(note)).toBeNull();
});
