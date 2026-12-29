import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Conversation, Message } from '../types';
import logger from '../utils/logger';
import { finalizeStreamedReply } from './chatStoreReplyFinalization';

/**
 * The copy of a forming reply that outlives the app.
 *
 * A reply lives in memory until it ends, so one cut off by a crash or a system kill was lost although the
 * person had been reading it (OGAM #374). While it forms, its text goes to its own small record every few
 * seconds: not into the chats, whose save rewrites the whole history. The record goes once the finished
 * reply is saved. One found at launch means the reply never ended, so it joins its chat as a stopped reply.
 */
const DRAFT_KEY = 'local-llm-reply-draft';
const SAVE_EVERY_MS = 2000;

interface ReplyDraft {
  conversationId: string;
  uuid: string;
  content: string;
  reasoningContent: string;
}

interface DraftState {
  conversations: Conversation[];
  streamingForConversationId: string | null;
  streamingMessageUuid: string | null;
  streamingMessage: string;
  streamingReasoningContent: string;
  addMessage(conversationId: string, message: Omit<Message, 'id' | 'timestamp'>): Message;
}

interface DraftStore {
  getState(): DraftState;
  subscribe(listener: (state: DraftState) => void): () => void;
  persist: { hasHydrated(): boolean; onFinishHydration(listener: () => void): () => void };
}

function formingReply(state: DraftState): ReplyDraft | null {
  const { streamingForConversationId, streamingMessageUuid, streamingMessage, streamingReasoningContent } = state;
  if (!streamingForConversationId || !streamingMessageUuid) return null;
  if (!streamingMessage && !streamingReasoningContent) return null;
  return {
    conversationId: streamingForConversationId,
    uuid: streamingMessageUuid,
    content: streamingMessage,
    reasoningContent: streamingReasoningContent,
  };
}

/** Put a reply the last launch never finished into its chat, unless the chat is gone or already has it. */
function restore(draft: ReplyDraft, state: DraftState): void {
  const chat = state.conversations.find(({ id }) => id === draft.conversationId);
  if (!chat || chat.messages.some(({ uuid }) => uuid === draft.uuid)) return;
  const { persisted, content, reasoningContent } = finalizeStreamedReply({
    streamingMessage: draft.content,
    streamingReasoningContent: draft.reasoningContent,
    streamingForConversationId: chat.id,
    conversationId: chat.id,
  });
  if (!persisted) return;
  state.addMessage(chat.id, { role: 'assistant', content, reasoningContent, turnStatus: 'cancelled', uuid: draft.uuid });
  logger.log('[STORAGE-SM] a reply the last launch never finished was put back in its chat');
}

/** Keep the forming reply of this store on disk, and put back what the last launch left. */
export function keepReplyDraft(store: DraftStore, chatsSaved: () => Promise<void>): void {
  // One storage call at a time, in order: a removal must never land after the next reply's first save.
  let queue: Promise<void> = Promise.resolve();
  const then = (step: () => Promise<unknown>) => {
    queue = queue.then(step).then(() => {}, error => logger.warn('[STORAGE-SM] reply draft:', error));
  };

  then(async () => {
    const saved = await AsyncStorage.getItem(DRAFT_KEY);
    if (!saved) return;
    if (!store.persist.hasHydrated()) await new Promise<void>(resolve => store.persist.onFinishHydration(() => resolve()));
    restore(JSON.parse(saved) as ReplyDraft, store.getState());
    await chatsSaved();
    await AsyncStorage.removeItem(DRAFT_KEY);
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onDisk = false;
  const save = () => {
    timer = null;
    const draft = formingReply(store.getState());
    if (!draft) return;
    onDisk = true;
    then(() => AsyncStorage.setItem(DRAFT_KEY, JSON.stringify(draft)));
  };
  store.subscribe(state => {
    if (formingReply(state)) {
      timer ??= setTimeout(save, SAVE_EVERY_MS);
      return;
    }
    // The reply ended, or its text moved to a saved message (a tool step) or was dropped (a retried attempt).
    if (timer) clearTimeout(timer);
    timer = null;
    if (!onDisk) return;
    onDisk = false;
    // After the finished reply is on disk, so a kill between the two still finds one of them.
    then(async () => {
      await chatsSaved();
      await AsyncStorage.removeItem(DRAFT_KEY);
    });
  });
}
