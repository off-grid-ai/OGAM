/**
 * Speak on a reply, with the phone's own voice in use and no voice downloaded.
 *
 * The person picks Phone voice on Models > Voice, chats, and taps Speak on the reply: the phone is
 * given the whole reply. The menu used to ask only about downloaded files, which this voice has none of.
 *
 * Real App, screens, chat and voice stack. Faked at the device edge: llama.rn, the phone's speech
 * service, the file system and RAM.
 */
import { launchVoiceApp } from '../../harness/proHarness';
import { installSystemSpeech } from '../../harness/systemSpeechDevice';

jest.unmock('@react-navigation/native');

it('reads a reply with the phone voice, with no voice downloaded', async () => {
  const h = await launchVoiceApp();
  const { rtl, view } = h;
  const phone = installSystemSpeech(h.boundary.litertEvents);
  const reply = 'The capital of France is Paris. It sits on the Seine.';

  await h.chat();
  await h.send('what is the capital of France?', reply);
  await h.actions();
  // No voice is chosen or downloaded yet, so there is nothing to speak with.
  expect(view.queryByTestId('action-speak')).toBeNull();
  rtl.fireEvent.press(view.getByTestId('action-copy'));
  await rtl.waitFor(() => expect(view.queryByTestId('action-menu')).toBeNull());

  rtl.fireEvent.press(view.getByLabelText('Back'));
  await h.voicePanel();
  rtl.fireEvent.press(await view.findByTestId('voice-model-system'));
  await rtl.waitFor(() => expect(rtl.within(view.getByTestId('voice-model-system')).getByText('In use')).toBeTruthy());

  rtl.fireEvent.press(view.getByTestId('chats-tab'));
  rtl.fireEvent.press(await view.findByTestId('conversation-item-0'));
  await view.findByTestId('assistant-message');
  await h.actions();
  rtl.fireEvent.press(await view.findByTestId('action-speak'));
  await rtl.waitFor(() => expect(phone.queue.map(({ text }) => text).join(' ')).toBe(reply));
  await h.close();
}, 60000);
