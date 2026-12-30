/**
 * Double tap on Send keeps the reply (Nord 5, 30 Dec 2026).
 *
 * Send, Stop and the mic share one spot. When the reply starts at once, Stop is there for the second of a double
 * tap 200-600 ms later: it ended the reply that was just asked for, and the chat showed only "Try again".
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { pastDoubleTap } from '../../harness/pastDoubleTap';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

async function sendAndWaitForStop() {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
  h.render();
  const input = await h.rtl.waitFor(() => h.view!.getByTestId('chat-input'));
  h.boundary.llama!.scriptCompletion({ text: 'The sea is wide and deep.', pauseAfter: 'The sea' });
  h.rtl.fireEvent.changeText(input, 'Tell me about the sea');
  h.rtl.fireEvent.press(h.view!.getByTestId('send-button'));
  const stop = await h.rtl.waitFor(() => h.view!.getByTestId('stop-button'), { interval: 5 });
  return { h, stop };
}

describe('double tap on Send', () => {
  it('the second tap, now on the Stop that took its place, does not end the reply', async () => {
    const { h, stop } = await sendAndWaitForStop();
    h.rtl.fireEvent.press(stop);
    await h.settle(50);
    expect(h.view!.queryByTestId('stop-button')).not.toBeNull();

    h.boundary.llama!.releaseStream();
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/The sea is wide and deep/)).not.toBeNull());
    expect(h.view!.queryByText('Try again')).toBeNull();
  }, 30000);

  it('Stop ends the reply as soon as the double tap has passed', async () => {
    const { h } = await sendAndWaitForStop();
    await pastDoubleTap();
    h.rtl.fireEvent.press(h.view!.getByTestId('stop-button'));
    await h.rtl.waitFor(() => expect(h.view!.queryByTestId('stop-button')).toBeNull());
    expect(h.view!.queryByText(/wide and deep/)).toBeNull();
  }, 30000);
});
