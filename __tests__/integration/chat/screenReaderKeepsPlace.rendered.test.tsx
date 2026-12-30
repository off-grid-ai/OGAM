import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

/**
 * Play review, 2026-07-08 (Samsung TalkBack, found helpful by 13): the screen reader jumps from the middle
 * of the chat to its end and all over. The list scrolled to the end each time it grew, and scrolling takes
 * the reader's place with it. A screen reader moves through rows without a drag, so nothing told the list
 * that the person was reading. Real ChatScreen; the reader's state and the list's scroll are the edges.
 */
describe('reading a chat while it grows', () => {
  const grow = async (screenReader: boolean) => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    // The harness starts the app's modules afresh, so the phone's edges are set after it.
    const { AccessibilityInfo, ScrollView } = require('react-native');
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(screenReader);
    h.render();
    await h.send('[test] Count to five.', { text: '1 2 3 4 5' });
    const list = await h.rtl.waitFor(() => h.view!.getByTestId('chat-message-list'));
    h.rtl.fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } });
    h.rtl.fireEvent(list, 'contentSizeChange', 400, 2000);
    // The chat has opened (it settles 400 ms after its last growth) and earlier scroll timers are done.
    await h.rtl.act(() => new Promise(resolve => setTimeout(resolve, 600)));

    // Counted from here: opening the chat did scroll, to its newest message.
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockClear();
    const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockClear();
    h.rtl.fireEvent(list, 'contentSizeChange', 400, 2400);
    h.rtl.fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 500 } } });
    await h.rtl.act(() => new Promise(resolve => setTimeout(resolve, 200)));
    const moved = scrollTo.mock.calls.length + scrollToEnd.mock.calls.length;
    return moved;
  };
  afterEach(() => jest.restoreAllMocks());

  it('with a screen reader on, the list stays where the reader is', async () => {
    expect(await grow(true)).toBe(0);
  });

  it('without one, the list follows to the newest words', async () => {
    expect(await grow(false)).toBeGreaterThan(0);
  });
});
