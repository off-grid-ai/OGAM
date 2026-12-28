/**
 * While you dictate, your words show in the message box's text row, where they land when you stop.
 * They used to be drawn over the row under it, squeezed beside the mic ("Chil dre …on", iPhone, 28 Dec 2026).
 * Real ChatScreen, mic gesture and whisperService; only the native speech engine is faked.
 */
import { StyleSheet } from 'react-native';
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

const dictate = async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', whisper: true });
  await h.setupWhisperModel('tiny.en');
  h.render();
  const { waitFor } = h.rtl;
  h.boundary.whisper!.setFileTranscript('hello world');
  await h.tapMic();
  await waitFor(() => expect(h.boundary.whisper!.hasRealtimeSubscriber()).toBe(true));
  const fieldShown = () => StyleSheet.flatten(h.view!.getByTestId('composer-pill').props.style).opacity !== 0;
  return { h, waitFor, fieldShown };
};

describe('live words while dictating', () => {
  it('take the place of an empty field, then land in it on stop', async () => {
    const { h, waitFor, fieldShown } = await dictate();
    await waitFor(() => expect(h.view!.getByTestId('voice-live-transcript')).toHaveTextContent('Ask anything'));
    expect(fieldShown()).toBe(false);

    h.rtl.act(() => h.boundary.whisper!.emitRealtime({ text: 'hello wor', recordingTime: 900 }));
    await waitFor(() => expect(h.view!.getByTestId('voice-live-transcript')).toHaveTextContent('hello wor'));

    await h.releaseMic();
    await waitFor(() => expect(h.view!.getByTestId('chat-input').props.value).toContain('hello world'));
    expect(h.view!.queryByTestId('voice-live-transcript')).toBeNull();
    expect(fieldShown()).toBe(true);
  });

  it('show under words typed while recording, which stay readable', async () => {
    const { h, waitFor, fieldShown } = await dictate();
    h.rtl.fireEvent.changeText(h.view!.getByTestId('chat-input'), 'Dear team');
    await waitFor(() => expect(fieldShown()).toBe(true));
    expect(h.view!.queryByTestId('voice-live-transcript')).toBeNull();

    h.rtl.act(() => h.boundary.whisper!.emitRealtime({ text: 'hello wor', recordingTime: 900 }));
    await waitFor(() => expect(h.view!.getByTestId('voice-live-transcript')).toHaveTextContent('hello wor'));
    expect(h.view!.getByTestId('chat-input').props.value).toBe('Dear team');
    await h.releaseMic();
    await waitFor(() => expect(h.view!.getByTestId('chat-input').props.value).toContain('hello world'));
  });
});
