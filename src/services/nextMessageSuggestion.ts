import {
  cleanSuggestion,
  NEXT_MESSAGE_MAX_TOKENS,
  suggestionMessages,
} from '@offgrid/models';
import { useAppStore } from '../stores/appStore';
import { useChatStore } from '../stores/chatStore';
import { useNextMessageStore } from '../stores/nextMessageStore';
import type { Message } from '../types';
import logger from '../utils/logger';
import { generateStandalone, stopStandalone } from './engines';

/**
 * The suggested next message after a reply (shared request and cleanup: @offgrid/models
 * chat-next-message). It runs on the active text engine once the reply is saved, never while a reply
 * is being written, and stops the moment the person types or sends, so it never holds up their turn.
 */

let running: Promise<void> | null = null;
/** Bumped by every new request and every cancel, so a stopped request never offers its result. */
let generation = 0;

/** Suggestions are on unless turned off in chat settings. */
export function nextMessageSuggestionsOn(): boolean {
  return useAppStore.getState().settings.chatSuggestions !== false;
}

/** Ask for a suggestion to follow `reply`, the latest message of the chat. */
export function suggestNextMessage(
  conversationId: string,
  asked: string,
  reply: Pick<Message, 'id' | 'content'>,
): void {
  if (!nextMessageSuggestionsOn() || !asked.trim() || !reply.content.trim()) return;
  const mine = ++generation;
  const now = Date.now();
  const messages: Message[] = suggestionMessages({
    asked,
    answer: reply.content,
    surface: 'mobile',
  }).map((message, index) => ({
    id: `next-message-${now}-${index}`,
    role: message.role,
    content: message.content,
    timestamp: now,
  }));
  running = generateStandalone(messages, undefined, { maxTokens: NEXT_MESSAGE_MAX_TOKENS })
    .then(raw => {
      const text = cleanSuggestion(raw);
      if (!text || mine !== generation || !nextMessageSuggestionsOn()) return;
      // Offer it only while the reply it follows is still the chat's last message, unchanged.
      const latest = useChatStore
        .getState()
        .conversations.find(conversation => conversation.id === conversationId)
        ?.messages.at(-1);
      if (latest?.id !== reply.id || latest.content !== reply.content) return;
      useNextMessageStore.getState().offer(conversationId, {
        messageId: reply.id,
        answer: reply.content,
        text,
      });
    })
    .catch(error => logger.log('[NextMessage] no suggestion:', error?.message ?? error))
    .finally(() => {
      if (mine === generation) running = null;
    });
}

/**
 * Stop a suggestion still being written, before the person's own turn uses the engine. Returns the wait
 * only when one was running, so an idle call costs the turn nothing (not even a tick before its first
 * feedback): `const stopping = cancelNextMessageSuggestion(); if (stopping) await stopping;`
 */
export function cancelNextMessageSuggestion(): Promise<void> | null {
  if (!running) return null;
  generation++;
  const pending = running;
  running = null;
  return stopStandalone().then(() => pending.catch(() => {}));
}
