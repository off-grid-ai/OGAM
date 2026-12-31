/**
 * The mic and a reading aloud share the phone. Seen on both phones: a mic tap during a reading, or the
 * first tap after a reading that began with the mic open, showed the mic as on and recorded nothing.
 * Real App, chat, voice stack and recorder; the speech service, the speech models and the disk are fakes.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { installSystemSpeech } from '../../harness/systemSpeechDevice';

jest.unmock('@react-navigation/native');

async function chatWithReply() {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', whisper: true, tts: true, pro: true } as never);
  const phone = installSystemSpeech();
  await h.setupWhisperModel('tiny.en');
  const { useTTSStore } = require('@offgrid/pro/audio/ttsStore');
  await useTTSStore.getState().setEngine('system');
  h.render();
  await h.send('what is the capital of France?', { text: 'The capital of France is Paris.' });
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/France is Paris/)).not.toBeNull(), { timeout: 4000 });
  const read = async () => {
    const said = phone.said.length;
    h.rtl.fireEvent.press(h.rtl.within(h.view!.getByTestId('assistant-message')).getByText('•••'));
    h.rtl.fireEvent.press(await h.view!.findByTestId('action-speak'));
    await h.rtl.waitFor(() => expect(phone.said.length).toBeGreaterThan(said));
    await h.rtl.waitFor(() => expect(useTTSStore.getState().playbackStatus).toBe('playing'));
  };
  const recording = () => h.boundary.whisper!.realtimeActive();
  return { h, read, recording, speech: () => useTTSStore.getState() };
}

it('a mic tap during a reading stops the reading and records', async () => {
  const { h, read, recording, speech } = await chatWithReply();
  await read();
  await h.tapMicOnce();
  await h.rtl.waitFor(() => expect(recording()).toBe(true));
  expect(speech().playbackStatus).toBe('idle');
  expect(speech().isSpeaking).toBe(false);
  await h.settle(200);
  expect(recording()).toBe(true);
});

it('after a reading that began with the mic open, the next mic tap records', async () => {
  const { h, read, recording, speech } = await chatWithReply();
  await h.tapMicOnce();
  await h.rtl.waitFor(() => expect(recording()).toBe(true));
  await read();
  expect(recording()).toBe(false);
  await h.rtl.act(async () => { speech().stop(); });
  await h.settle(200);
  expect(recording()).toBe(false);
  await h.tapMicOnce();
  await h.rtl.waitFor(() => expect(recording()).toBe(true));
});

it('a reading carries on when the person comes back to the app, and a pause they chose stays', async () => {
  const { h, read, speech } = await chatWithReply();
  const leaveAndReturn = async () => {
    await h.rtl.act(async () => { h.boundary.emitAppStateChange('inactive'); h.boundary.emitAppStateChange('background'); });
    expect(speech().playbackStatus).toBe('paused');
    await h.rtl.act(async () => { h.boundary.emitAppStateChange('active'); });
  };
  await read();
  await leaveAndReturn();
  await h.rtl.waitFor(() => expect(speech().playbackStatus).toBe('playing'));
  expect(speech().isSpeaking).toBe(true);
  await h.rtl.act(async () => { speech().pause(); });
  await leaveAndReturn();
  expect(speech().playbackStatus).toBe('paused');
});

it('a dictation with no words says nothing was heard', async () => {
  const { h, recording } = await chatWithReply();
  await h.tapMicOnce();
  await h.rtl.waitFor(() => expect(recording()).toBe(true));
  h.boundary.whisper!.setFileTranscript('');
  await h.tapMicOnce();
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('transcription-notice')?.props.children).toMatch(/Didn't hear anything/), { timeout: 4000 });
});

it('voice mode says it is listening, and says so when nothing was heard', async () => {
  const { h } = await chatWithReply();
  await h.enterVoiceMode();
  h.boundary.whisper!.setFileTranscript('');
  const mic = () => h.view!.getByTestId('voice-record-button-audio');
  await h.settle(2100);
  h.rtl.fireEvent.press(mic());
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('voice-mode-status')?.props.children).toBe('Listening'));
  h.rtl.fireEvent.press(mic());
  await h.rtl.waitFor(() => expect(h.view!.queryByTestId('voice-mode-status')?.props.children).toMatch(/Didn't hear anything/), { timeout: 4000 });
});
