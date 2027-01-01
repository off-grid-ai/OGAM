/**
 * DEVICE 2026-07-14: switching thinking was one turn late, because the send read the setting from an older render.
 * A turn on LiteRT thinks only when the conversation it opens says so, so this reads what reached the engine.
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

it('the next message follows the thinking switch as it is now', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
  h.render();
  const openedWith = async (thinkingEnabled: boolean, text: string): Promise<string> => {
    h.useAppStore.getState().updateSettings({ thinkingEnabled });
    await h.send(text, { content: `Reply to ${text}` });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(new RegExp(`Reply to ${text}`))).not.toBeNull());
    return String(h.boundary.litert.calls.resetConversation.at(-1)![0]);
  };

  expect(await openedWith(false, 'one')).not.toContain('<|think|>');
  const on = await openedWith(true, 'two');
  expect(on.match(/<\|think\|>/g)).toHaveLength(1);
  expect(on.startsWith('<|think|>')).toBe(true);
  expect(await openedWith(false, 'three')).not.toContain('<|think|>');
});
