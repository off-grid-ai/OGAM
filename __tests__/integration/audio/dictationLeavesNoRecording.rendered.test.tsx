/**
 * Dictation needs the words, not the sound: its recording goes once they are written, or when it is
 * cancelled. A voice note's recording stays, because the chat plays it. Real chat, composer, recorder
 * service and transcription; the microphone, the speech model and the disk are the fakes.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

/** The phone's recorder: each start writes a new file where the app asked for it. */
function realFiles(h: Harness) {
  const fs = h.boundary.fs!;
  const { AudioRecorder } = require('react-native-audio-api');
  const made: string[] = [];
  AudioRecorder.mockImplementation(() => {
    let path = '';
    return {
      enableFileOutput: (o: { subDirectory: string; fileNamePrefix: string }) => {
        path = `${fs.DocumentDirectoryPath}/${o.subDirectory}/${o.fileNamePrefix}_20261231_170000.wav`;
        return { status: 'success' };
      },
      start: () => { fs.seedFile(path, 64_000); made.push(path); return { status: 'success' }; },
      stop: () => ({ status: 'success', path, size: 64_000, duration: 2 }),
      isRecording: () => false,
      onAudioReady: () => ({ status: 'success' }),
      clearOnAudioReady: () => {},
    };
  });
  return { made, left: () => fs.listFiles(`${fs.DocumentDirectoryPath}/audio-input`) };
}

it('dictated words land in the message box and the recording is gone', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android', whisper: true, audio: true });
  await h.setupWhisperModel('tiny.en');
  h.render();
  const files = realFiles(h);
  h.boundary.whisper!.setFileTranscript('draw a dog');
  await h.tapMic();
  await h.rtl.waitFor(() => expect(files.made).toHaveLength(1));
  await h.releaseMic();
  await h.rtl.waitFor(() => expect(h.view!.getByTestId('chat-input').props.value ?? '').toContain('draw a dog'), { timeout: 4000 });
  await h.rtl.waitFor(() => expect(files.left()).toEqual([]));
});

it('a cancelled recording is gone', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android', whisper: true, audio: true });
  const files = realFiles(h);
  const { audioRecorderService } = require('../../../src/services/audioRecorderService');
  await audioRecorderService.startRecording();
  expect(files.left()).toHaveLength(1);
  audioRecorderService.cancelRecording();
  await h.rtl.waitFor(() => expect(files.left()).toEqual([]));
});

it('a voice note keeps its recording, for the chat to play', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', whisper: true, tts: true, pro: true } as never);
  await h.setupWhisperModel('tiny.en');
  h.render();
  await h.enterVoiceMode();
  const files = realFiles(h);
  await h.voiceSend('what is a rainbow', { text: 'Light in drops.' });
  await h.rtl.waitFor(() => {
    const notes = h.useChatStore.getState().conversations
      .flatMap((c: { messages: { attachments?: { type: string; uri: string }[] }[] }) => c.messages)
      .flatMap((m: { attachments?: { type: string; uri: string }[] }) => m.attachments ?? []).filter((a: { type: string }) => a.type === 'audio');
    expect(notes.map((a: { uri: string }) => a.uri)).toEqual(files.made);
  }, { timeout: 6000 });
  expect(files.left()).toHaveLength(1);
});
