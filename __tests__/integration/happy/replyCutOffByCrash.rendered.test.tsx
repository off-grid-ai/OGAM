/**
 * A reply the app was closed in the middle of is still in its chat at the next launch (OGAM #374).
 *
 * A kill gives the app no chance to do anything, so the storage as it was at that moment is what the next
 * launch finds. Real Home, chat list and chat screens, real gestures, the real chat store and AsyncStorage
 * (faked only as a leaf); the model's stream is paused where the app dies.
 */
import AsyncStorageModule from '@react-native-async-storage/async-storage';
import { closeApp, relaunchApp, renderedThread, setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

type Storage = typeof AsyncStorageModule;
const storage = (): Storage => {
  const mod = require('@react-native-async-storage/async-storage');
  return mod.default ?? mod;
};

/** Everything on disk now. */
async function disk(): Promise<Map<string, string>> {
  const all = new Map<string, string>();
  for (const key of await storage().getAllKeys()) {
    const value = await storage().getItem(key);
    if (value !== null) all.set(key, value);
  }
  return all;
}

/** Relaunch onto the disk as it was when the system killed the app. */
async function relaunchFrom(atKill: Map<string, string>) {
  await closeApp();
  await new Promise(resolve => setTimeout(resolve, 50)); // the old launch's last writes, which a kill never makes
  await storage().clear();
  for (const [key, value] of atKill) await storage().setItem(key, value);
  return relaunchApp();
}

const onDisk = async (text: string) => [...(await disk()).values()].some(value => value.includes(text));

describe('a reply cut off when the app is killed', () => {
  it('is in its chat after the next launch, once, and stays there', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
    h.render();
    h.boundary.llama!.scriptCompletion({ text: 'The tide turns twice a day.', pauseAfter: 'The tide turns' });
    await h.tapSend('about tides');
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/The tide turns/)).not.toBeNull());
    await h.rtl.waitFor(async () => expect(await onDisk('The tide turns')).toBe(true), { timeout: 6000 });
    const atKill = await disk();

    const r = await relaunchFrom(atKill);
    const chat = await r.openChatFromList(r.renderChatList(), 'about tides');
    const cutOff = ['user: about tides', 'assistant: The tide turns'].map(line => expect.stringContaining(line));
    await r.rtl.waitFor(() => expect(renderedThread(chat)).toEqual(cutOff));

    const again = await relaunchApp();
    const reopened = await again.openChatFromList(again.renderChatList(), 'about tides');
    await again.rtl.waitFor(() => expect(renderedThread(reopened)).toEqual(cutOff));
  });

  it('a reply that finished is not added a second time', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
    h.render();
    h.boundary.llama!.scriptCompletion({ text: 'The tide turns twice a day.', pauseAfter: 'The tide turns' });
    await h.tapSend('about tides');
    await h.rtl.waitFor(async () => expect(await onDisk('The tide turns')).toBe(true), { timeout: 6000 });
    const draft = await disk();
    await h.rtl.act(async () => { h.boundary.llama!.releaseStream(); });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/twice a day\./)).not.toBeNull());
    await h.rtl.waitFor(async () => expect(await onDisk('twice a day.')).toBe(true));
    // The app dies after the finished reply is saved and before its draft is cleared.
    const atKill = new Map([...draft, ...(await disk())]);

    const r = await relaunchFrom(atKill);
    const chat = await r.openChatFromList(r.renderChatList(), 'about tides');
    await r.rtl.waitFor(() =>
      expect(renderedThread(chat)).toEqual([
        expect.stringContaining('user: about tides'),
        expect.stringContaining('assistant: The tide turns twice a day.'),
      ]));
  });
});
