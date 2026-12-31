/**
 * With the keyboard up the chat list is shorter than a picture's row. Following the end then showed the
 * caption and buttons with the picture itself above the screen. The list lands on the picture's top.
 *
 * Real ChatScreen and image pipeline. Row and list heights come from the native layout, faked here.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

async function drawInAChat(listHeight: number) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
  h.render();
  await h.placeImageModel();
  const { FlatList } = require('react-native');
  const toRow = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const view = h.view!;
  await h.openScreen('Chat', {});
  h.rtl.fireEvent.press(view.getByTestId('quick-settings-button'));
  h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('quick-image-mode')));
  h.rtl.fireEvent.changeText(view.getByTestId('chat-input'), 'A green door');
  h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('send-button')));
  const list = await h.rtl.waitFor(() => view.getByTestId('chat-message-list'));
  const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } });
  h.rtl.fireEvent(list, 'layout', layout(listHeight));
  const { useChatStore } = require('../../../src/stores/chatStore');
  const picture = () => useChatStore.getState().conversations
    .flatMap((c: any) => c.messages).find((m: any) => m.role === 'assistant' && m.attachments?.length);
  await h.settle(900); // the chat has opened
  await h.rtl.waitFor(() => expect(picture()).toBeTruthy(), { timeout: 8000 });
  toRow.mockClear();
  h.rtl.fireEvent(await h.rtl.waitFor(() => view.getByTestId(`chat-row-${picture().id}`)), 'layout', layout(480));
  await h.settle(400);
  return toRow;
}

it('lands on the top of a picture taller than the space the keyboard leaves', async () => {
  const toRow = await drawInAChat(300);
  expect(toRow).toHaveBeenCalledWith({ index: 1, viewPosition: 0, animated: true });
});

it('keeps following the end when the whole picture fits', async () => {
  const toRow = await drawInAChat(700);
  expect(toRow).not.toHaveBeenCalled();
});
