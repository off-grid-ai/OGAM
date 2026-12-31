import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Conversation } from '../types';
import logger from '../utils/logger';

/**
 * Questions that wait for the first chat model outlive the app.
 *
 * The chat says "Ask now. It answers when it is ready", and the download carries on with the app closed.
 * The question itself lived in memory, so closing the app before the model landed lost it. While it waits
 * it has its own small record; it goes once the chat holds the question.
 */
const WAITING_KEY = 'local-llm-waiting-questions';

/** What this needs of a queued message; the queue keeps the rest. */
interface Question {
  id: string;
  conversationId: string;
  text: string;
  waitsForModel?: boolean;
}

interface QueueState<Q> {
  sendingTurn?: readonly Q[] | null;
  queuedMessages: readonly Q[];
}

interface WaitingQueue<Q> {
  getState(): QueueState<Q>;
  subscribe(listener: () => void): () => void;
  /** Puts questions from the last launch before anything asked in this one. */
  restoreWaiting(entries: Q[]): void;
}

interface Chats {
  getState(): { conversations: Conversation[] };
  persist: { hasHydrated(): boolean; onFinishHydration(listener: () => void): () => void };
}

/** Waiting, or taken from the queue and not in its chat yet. */
function unanswered<Q extends Question>({ sendingTurn, queuedMessages }: QueueState<Q>): Q[] {
  return [...(sendingTurn ?? []), ...queuedMessages].filter(entry => entry.waitsForModel);
}

/** The chat is still here and does not hold the question yet: the app can close right after it was sent. */
function stillWaits(entry: Question, conversations: Conversation[]): boolean {
  const chat = conversations.find(({ id }) => id === entry.conversationId);
  // A queued message's id starts with the time it was asked.
  const askedAt = Number.parseInt(entry.id, 10) || 0;
  return !!chat && !chat.messages.some(message =>
    message.role === 'user' && message.timestamp >= askedAt && message.content.includes(entry.text));
}

/** Keep the waiting questions on disk, and put back what the last launch left. */
export function keepWaitingQuestions<Q extends Question>(queue: WaitingQueue<Q>, chats: Chats, chatsSaved: () => Promise<void>): void {
  // One storage call at a time, in order: the first read is done before anything is written.
  let steps: Promise<void> = Promise.resolve();
  const then = (step: () => Promise<unknown>) => {
    steps = steps.then(step).then(() => {}, error => logger.warn('[STORAGE-SM] waiting questions:', error));
  };
  let onDisk = '[]';
  let read = false;

  const putBack = async (): Promise<void> => {
    const saved = await AsyncStorage.getItem(WAITING_KEY);
    read = true;
    if (!saved) return;
    onDisk = saved;
    if (!chats.persist.hasHydrated()) {
      await new Promise<void>(resolve => { chats.persist.onFinishHydration(() => resolve()); });
    }
    const entries = (JSON.parse(saved) as Q[]).filter(entry => stillWaits(entry, chats.getState().conversations));
    if (entries.length) logger.log(`[QUEUE-SM] ${entries.length} waiting question(s) put back after a restart`);
    queue.restoreWaiting(entries);
  };
  then(putBack);

  queue.subscribe(() => then(async () => {
    // A record that could not be read at launch is read before anything replaces it.
    if (!read) await putBack();
    // The spoken turn's floor belongs to the session that asked: it is not kept.
    const next = JSON.stringify(unanswered(queue.getState()).map(entry => ({ ...entry, voiceTurn: undefined })));
    if (next === onDisk) return;
    // The chat with the question in it is on disk before its record goes.
    await chatsSaved();
    if (next === '[]') await AsyncStorage.removeItem(WAITING_KEY);
    else await AsyncStorage.setItem(WAITING_KEY, next);
    onDisk = next;
  }));
}
