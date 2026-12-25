/**
 * The phone's own speech recognition as a transcription model.
 *
 * From the person's side: where the phone has it, Models > Transcription and the picker offer it with
 * nothing to download or delete; dictation then puts the words in the composer; and when the phone
 * cannot, the composer says what to do, or a downloaded Whisper model transcribes instead.
 *
 * Real screens, stores and transcription service. Faked at the device edge: the phone's recognizer
 * (systemSpeechDevice), whisper.rn, the recorder, the file system and RAM.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { installSystemSpeech } from '../../harness/systemSpeechDevice';

jest.unmock('@react-navigation/native');

const GB = 1024 * 1024 * 1024;
const CARD = 'transcription-model-card-system';

async function chatWithPhone(opts: { recognizes?: boolean; whisperToo?: boolean } = {}) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android', whisper: true });
  const phone = installSystemSpeech(h.boundary.litertEvents, { recognizes: opts.recognizes });
  const docs = h.boundary.fs!.DocumentDirectoryPath;
  if (opts.whisperToo) h.boundary.fs!.seedFile(`${docs}/whisper-models/ggml-tiny.en.bin`, 75 * 1024 * 1024);
  const React = require('react');
  const { TranscriptionModelsTab } = require('../../../src/screens/ModelsScreen/TranscriptionModelsTab');
  const tab = h.renderAside(React.createElement(TranscriptionModelsTab, { showRemoteModels: false }));
  await h.settle(100);
  return { h, phone, tab };
}

type Chat = Awaited<ReturnType<typeof chatWithPhone>>;

/** Pick the phone's recognition on the Transcription tab, open the chat, and say something. */
async function dictateWithPhone({ h, tab }: Chat) {
  h.rtl.fireEvent.press(tab.getByTestId(CARD));
  await h.rtl.waitFor(() => expect(tab.getByTestId(CARD).props.accessibilityState.selected).toBe(true));
  tab.unmount();
  h.render();
  await h.tapMic();
  await h.settle(300);
  await h.releaseMic();
  await h.settle(1200);
  return h.view!;
}

const composer = (view: { getByTestId: (id: string) => { props: { value?: string } } }) =>
  view.getByTestId('chat-input').props.value ?? '';

describe('the phone recognizes speech', () => {
  it('is offered with nothing to download or delete, and writes what was said', async () => {
    const chat = await chatWithPhone();
    expect(chat.tab.queryByTestId(`${CARD}-download`)).toBeNull();
    expect(chat.tab.queryByTestId(`${CARD}-delete`)).toBeNull();

    chat.phone.willHear('remind me to call Sam');
    const view = await dictateWithPhone(chat);
    await chat.h.rtl.waitFor(() => expect(composer(view)).toBe('remind me to call Sam'), { timeout: 4000 });
    // The phone does not detect the language: it is told the one in use.
    expect(chat.phone.heardFiles).toEqual([expect.objectContaining({ language: 'en' })]);
    expect(view.queryByTestId('transcription-notice')).toBeNull();
  });

  it('is left out where the phone cannot do it by itself', async () => {
    const { tab } = await chatWithPhone({ recognizes: false });
    expect(tab.getByTestId('transcription-model-card-0')).toBeTruthy();
    expect(tab.queryByTestId(CARD)).toBeNull();
  });

  it('is in the transcription picker, first and ready to use', async () => {
    const { h, tab } = await chatWithPhone();
    tab.unmount();
    const React = require('react');
    const { WhisperPickerSheet } = require('../../../src/components/models/WhisperPickerSheet');
    const sheet = h.renderAside(React.createElement(WhisperPickerSheet, { visible: true, onClose: () => undefined }));
    h.rtl.fireEvent.press(await sheet.findByText('Phone speech recognition'));
    const { useWhisperStore } = require('../../../src/stores/whisperStore');
    await h.rtl.waitFor(() => expect(useWhisperStore.getState().isModelLoaded).toBe(true));
    expect(useWhisperStore.getState().downloadedModelId).toBe('system-speech');
    expect(sheet.queryByLabelText('Delete Phone speech recognition transcription model')).toBeNull();
  });

  it('says what to do when the phone has not got the language yet', async () => {
    const chat = await chatWithPhone();
    chat.phone.willHear({ code: 'language-not-installed', message: 'not downloaded' });
    const view = await dictateWithPhone(chat);
    await chat.h.rtl.waitFor(() => {
      expect(view.getByText(/Your phone needs to download English speech recognition\. Say yes if it asks, then try again\./)).toBeTruthy();
    }, { timeout: 4000 });
    expect(composer(view)).toBe('');
  });

  it('says the same when a saved voice message is transcribed again', async () => {
    const chat = await chatWithPhone();
    chat.h.rtl.fireEvent.press(chat.tab.getByTestId(CARD));
    await chat.h.rtl.waitFor(() => expect(chat.tab.getByTestId(CARD).props.accessibilityState.selected).toBe(true));
    chat.phone.willHear({ code: 'language-not-installed', message: 'not downloaded' });
    const path = `${chat.h.boundary.fs!.DocumentDirectoryPath}/audio-input/saved.wav`;
    chat.h.boundary.fs!.seedFile(path, 64_000);
    const { handleTranscribeAgainFn } = require('../../../src/screens/ChatScreen/useChatMessageHandlers');
    const shown: { message?: string }[] = [];
    await handleTranscribeAgainFn({
      message: { id: 'said', role: 'user', content: '' },
      attachment: { id: 'saved', type: 'audio', uri: `file://${path}` },
      activeConversationId: 'chat',
      updateMessageTranscription: () => { throw new Error('nothing was transcribed'); },
      setAlertState: (alert: { message?: string }) => shown.push(alert),
    });
    expect(shown.map(({ message }) => message)).toEqual([
      'Your phone needs to download English speech recognition. Say yes if it asks, then try again.',
    ]);
  });

  it('lets a downloaded Whisper model transcribe when the phone fails', async () => {
    const chat = await chatWithPhone({ whisperToo: true });
    chat.phone.willHear({ code: 'recognizer', message: 'code 11' });
    chat.h.boundary.whisper!.setFileTranscript('take a note');
    const view = await dictateWithPhone(chat);
    await chat.h.rtl.waitFor(() => expect(composer(view)).toBe('take a note'), { timeout: 4000 });
    expect(view.getByTestId('transcription-notice').props.children).toBe(
      "Your phone couldn't transcribe that, so Whisper did.",
    );
  });

  it('gives the stand-in Whisper model\'s memory back when a reply starts on a small phone', async () => {
    const chat = await chatWithPhone({ whisperToo: true });
    chat.phone.willHear({ code: 'recognizer', message: 'code 11' });
    chat.h.boundary.whisper!.setFileTranscript('take a note');
    const view = await dictateWithPhone(chat);
    await chat.h.rtl.waitFor(() => expect(composer(view)).toBe('take a note'), { timeout: 4000 });

    const { whisperService } = require('../../../src/services/whisperService');
    const { modelResidencyManager } = require('../../../src/services/modelResidency');
    const { hardwareService } = require('../../../src/services/hardware');
    expect(whisperService.isModelLoaded()).toBe(true);
    chat.h.boundary.setRam({ platform: 'android', totalBytes: 6 * GB, availBytes: 5 * GB });
    await hardwareService.refreshMemoryInfo();
    await modelResidencyManager.reclaimSttForGeneration();
    expect(whisperService.isModelLoaded()).toBe(false);
  });

  it('does not let a recording the person moved on from disturb the next one', async () => {
    const { h, phone, tab } = await chatWithPhone({ whisperToo: true });
    h.rtl.fireEvent.press(tab.getByTestId(CARD));
    await h.rtl.waitFor(() => expect(tab.getByTestId(CARD).props.accessibilityState.selected).toBe(true));
    const { whisperService } = require('../../../src/services/whisperService');
    const notices: string[] = [];
    whisperService.onNotice((notice: string) => notices.push(notice));
    const heard: string[] = [];
    const record = () => whisperService.startRealtimeTranscription(
      (result: { text: string; isCapturing: boolean }) => { if (!result.isCapturing) heard.push(result.text); },
      { language: 'en' },
    );

    phone.willHear({ code: 'recognizer', message: 'code 11' });
    const answerNow = phone.thinksUntilTold();
    await record();
    await whisperService.stopTranscription();
    await h.rtl.waitFor(() => expect(phone.heardFiles).toHaveLength(1));
    await record();
    answerNow();
    await h.settle(200);
    expect(notices).toEqual([]);

    phone.willHear('the second note');
    await whisperService.stopTranscription();
    await h.rtl.waitFor(() => expect(heard).toContain('the second note'));
    expect(whisperService.getLoadedModelPath()).toBe('system-speech');
  });

  it('writes down a second recording that waits while Whisper steps in for the first', async () => {
    const { h, phone, tab } = await chatWithPhone({ whisperToo: true });
    h.rtl.fireEvent.press(tab.getByTestId(CARD));
    await h.rtl.waitFor(() => expect(tab.getByTestId(CARD).props.accessibilityState.selected).toBe(true));
    const { whisperService } = require('../../../src/services/whisperService');
    phone.willHear({ code: 'recognizer', message: 'code 11' });
    h.boundary.whisper!.setFileTranscript('take a note');

    await expect(Promise.all([
      whisperService.transcribeFile('/docs/one.wav', { language: 'en' }),
      whisperService.transcribeFile('/docs/two.wav', { language: 'en' }),
    ])).resolves.toEqual(['take a note', 'take a note']);
  });
});
