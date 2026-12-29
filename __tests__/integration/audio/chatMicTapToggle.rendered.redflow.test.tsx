/**
 * A chat mic supports both paths from the same control: one short tap keeps the
 * recording open, and the next short tap stops it. This mounts the real chat,
 * recorder controller, Whisper service, and composer. Only native device leaves
 * are faked by the shared harness.
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

describe('chat mic tap-to-record', () => {
  it('keeps recording after one tap and stops on the next tap', async () => {
    const h = await setupChatScreen({ navigation: 'real',
      engine: 'llama',
      platform: 'android',
      whisper: true,
    });
    await h.setupWhisperModel('tiny.en');
    h.render();

    await h.tapMicOnce();
    await h.rtl.waitFor(() => {
      expect(h.boundary.whisper!.realtimeActive()).toBe(true);
      expect(h.view!.getByText('Tap mic to stop')).toBeTruthy();
    });

    // The final text is the recording's transcript.
    h.boundary.whisper!.setFileTranscript('tap recording works');
    await h.tapMicOnce();
    await h.rtl.waitFor(
      () => {
        expect(h.boundary.whisper!.realtimeActive()).toBe(false);
        expect(h.view!.queryByText('Tap mic to stop')).toBeNull();
      },
      { timeout: 4000 },
    );

    await h.rtl.waitFor(() => {
      expect(h.view!.getByTestId('chat-input').props.value).toContain(
        'tap recording works',
      );
    });
  }, 30000);

  it('a second tap on Send, now on the mic that took its place, records nothing', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', whisper: true });
    await h.setupWhisperModel('tiny.en');
    h.render();
    await h.settle(3000); // no reply has just ended, so only Send's own grace can stop the tap
    const input = await h.rtl.waitFor(() => h.view!.getByTestId('chat-input'));
    h.rtl.fireEvent.changeText(input, 'hello');
    h.rtl.fireEvent.press(h.view!.getByTestId('send-button'));
    expect(h.view!.queryByTestId('send-button')).toBeNull();

    await h.tapMicOnce({ atOnce: true });
    await h.settle(300);
    expect(h.boundary.whisper!.realtimeActive()).toBe(false);
    expect(h.view!.queryByText('Tap mic to stop')).toBeNull();
  }, 30000);

  it('text typed and cleared while recording never blocks the tap that stops it', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', whisper: true });
    await h.setupWhisperModel('tiny.en');
    h.render();
    await h.tapMicOnce();
    await h.rtl.waitFor(() => expect(h.boundary.whisper!.realtimeActive()).toBe(true));
    const input = h.view!.getByTestId('chat-input');
    h.rtl.fireEvent.changeText(input, 'hello');
    h.rtl.fireEvent.changeText(input, '');

    await h.tapMicOnce({ atOnce: true });
    await h.rtl.waitFor(() => expect(h.boundary.whisper!.realtimeActive()).toBe(false), { timeout: 4000 });
  }, 30000);
});
