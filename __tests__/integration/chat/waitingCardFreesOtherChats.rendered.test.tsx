/**
 * A card that waits for the person holds up only its own chat. From a plain question a small model asked to save a
 * skill; its card waited 25 minutes, and every other chat said "1 queued" with no reason (Android emulator,
 * Qwen 3.5 0.8B, 2027-01-02).
 *
 * The real chat screen, stores, generation service, tool loop and self setup; the native engine is faked.
 */
import { setupChatScreen, renderedThread } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

const saveAnn = { text: '', toolCalls: [{ id: 'call-1', type: 'function', function: {
  name: 'save_skill', arguments: JSON.stringify({ name: 'Ann', description: 'About Ann', instructions: 'Say her age.' }),
} }] } as never;

it('another chat is answered while a card waits, and a later yes still makes the change', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
  h.render();
  // App.tsx does this at start.
  require('../../../src/services/tools/extensions').registerToolExtension(require('../../../src/services/selfSetup/selfSetupExtension').selfSetupExtension);
  // Any tool turned on brings the set-up tools into the question, as in the chat it was found in.
  await h.rtl.act(async () => { h.useAppStore.getState().updateSettings({ enabledTools: ['calculator'] }); });
  const view = h.view!;
  const { useChatStore } = require('../../../src/stores/chatStore');
  const { listPhoneSkills } = require('../../../src/services/selfSetup/skillStore');
  const shows = (words: string) => h.rtl.waitFor(
    () => expect(renderedThread(view).some(line => line.includes(words))).toBe(true), { timeout: 8000 });

  h.boundary.llama!.scriptCompletions([saveAnn, { text: 'Tap yes on the card when you want it.' }, { text: 'Mars.' }]);
  await h.tapSend('Give me JSON for a person called Ann, age 30');
  await h.rtl.waitFor(() => expect(view.queryByTestId('setup-ask')).not.toBeNull(), { timeout: 8000 });
  const first = useChatStore.getState().activeConversationId;

  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(useChatStore.getState().createConversation('m')); });
  expect(view.queryByTestId('setup-ask')).toBeNull();
  await h.tapSend('Name one planet, in one word');
  await shows('Mars.');

  await h.rtl.act(async () => { useChatStore.getState().setActiveConversation(first); });
  await shows('Tap yes on the card when you want it.');
  expect(listPhoneSkills()).toEqual([]);
  await h.rtl.act(async () => { h.rtl.fireEvent.press(view.getByTestId('setup-ask-yes')); });
  await h.rtl.waitFor(() => expect(listPhoneSkills().map((s: { name: string }) => s.name)).toEqual(['Ann']));
  expect(view.queryByTestId('setup-ask')).toBeNull();
}, 60_000);
