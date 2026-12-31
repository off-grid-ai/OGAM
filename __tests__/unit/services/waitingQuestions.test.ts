/**
 * The record of questions that wait for the first chat model, when the phone's storage fails a read at
 * launch. The journey through the chat is in __tests__/integration/chat.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { keepWaitingQuestions } from '../../../src/services/waitingQuestions';

const KEY = 'local-llm-waiting-questions';
type Entry = { id: string; conversationId: string; text: string; waitsForModel: boolean };
const question = (id: string, text: string): Entry => ({ id, conversationId: 'chat', text, waitsForModel: true });
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function queueOf(queuedMessages: Entry[] = []) {
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());
  return {
    getState: () => ({ queuedMessages }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    restoreWaiting: (entries: Entry[]) => { queuedMessages = [...entries, ...queuedMessages]; changed(); },
    ask: (entry: Entry) => { queuedMessages = [...queuedMessages, entry]; changed(); },
  };
}
const chats = {
  getState: () => ({ conversations: [{ id: 'chat', messages: [] }] as never }),
  persist: { hasHydrated: () => true, onFinishHydration: () => () => {} },
};

beforeEach(() => AsyncStorage.clear());
afterEach(() => jest.restoreAllMocks());

it('a read that failed at launch loses no earlier question when a new one is asked', async () => {
  await AsyncStorage.setItem(KEY, JSON.stringify([question('1', 'earlier')]));
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk busy'));
  const queue = queueOf();
  keepWaitingQuestions(queue, chats, async () => {});
  await settle();
  queue.ask(question('2', 'new'));
  await settle();
  expect(queue.getState().queuedMessages.map(({ text }) => text)).toEqual(['earlier', 'new']);
  expect(JSON.parse((await AsyncStorage.getItem(KEY))!).map(({ text }: Entry) => text)).toEqual(['earlier', 'new']);
});
