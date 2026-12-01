import {
  cleanSuggestion,
  NEXT_MESSAGE_MAX_TOKENS,
  suggestionAfterThought,
  suggestionMessages,
} from '@offgrid/models';
import { useAppStore } from '../stores/appStore';
import { useChatStore } from '../stores/chatStore';
import { useNextMessageStore } from '../stores/nextMessageStore';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import type { Message } from '../types';
import logger from '../utils/logger';
import {
  continueStandalone,
  generateStandaloneOutput,
  isRemoteTextModelActive,
  stopStandalone,
} from './engines';

/**
 * The suggested next message after a reply (shared request and cleanup: @offgrid/models
 * chat-next-message). It runs on the active text engine once the reply is saved, never while a reply
 * is being written, and stops the moment the person types or sends, so it never holds up their turn.
 */

let running: Promise<void> | null = null;
/** Bumped by every new request and every cancel, so a stopped request never offers its result. */
let generation = 0;

/** Models that reasoned even when handed their own thought, so asking them again only burns time. */
const thinksAnyway = new Set<string>();

/** The text model a suggestion runs on right now. */
function textModelKey(): string {
  return isRemoteTextModelActive()
    ? `remote:${useRemoteServerStore.getState().activeRemoteTextModelId ?? ''}`
    : `local:${useAppStore.getState().activeModelId ?? ''}`;
}

/** Turn the shared request shape into chat messages for the engine. */
function asMessages(
  request: readonly { role: Message['role']; content: string }[],
  now: number,
): Message[] {
  return request.map((message, index) => ({
    id: `next-message-${now}-${index}`,
    role: message.role,
    content: message.content,
    timestamp: now,
  }));
}

/**
 * The suggestion text, or null. Some small models (LFM3 1.7B) reason even with thinking off; they get
 * their own thought back as the finished start of the reply, so they write the line next. A model that
 * still gives nothing is skipped from then on.
 */
async function writeSuggestion(
  asked: string,
  answer: string,
  mine: number,
): Promise<string | null> {
  const model = textModelKey();
  if (thinksAnyway.has(model)) return null;
  const now = Date.now();
  const request = suggestionMessages({ asked, answer, surface: 'mobile' });
  const options = { maxTokens: NEXT_MESSAGE_MAX_TOKENS };
  const first = await generateStandaloneOutput(
    asMessages(request, now),
    undefined,
    options,
  );
  const text = cleanSuggestion(first.answer);
  if (text || !first.thought || mine !== generation) return text;
  const retry = cleanSuggestion(
    await continueStandalone(
      asMessages(suggestionAfterThought(request, first.thought), now),
      options,
    ),
  );
  if (!retry) thinksAnyway.add(model);
  return retry;
}

/** Suggestions are on unless turned off in chat settings. */
function nextMessageSuggestionsOn(): boolean {
  return useAppStore.getState().settings.chatSuggestions !== false;
}

/** Ask for a suggestion to follow `reply`, the latest message of the chat. */
export function suggestNextMessage(
  conversationId: string,
  asked: string,
  reply: Pick<Message, 'id' | 'content'>,
): void {
  if (!nextMessageSuggestionsOn() || !asked.trim() || !reply.content.trim())
    return;
  const mine = ++generation;
  running = writeSuggestion(asked, reply.content, mine)
    .then(text => {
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
    .catch(error =>
      logger.log('[NextMessage] no suggestion:', error?.message ?? error),
    )
    .finally(() => {
      if (mine === generation) running = null;
    });
}

// A stop still unwinding: every caller waits for it, even one that comes after the stop began
// (a send right after Settings turned suggestions off), so no turn starts on a busy engine.
let stopping: Promise<void> | null = null;

/**
 * Stop a suggestion still being written, before the person's own turn uses the engine. Returns the wait
 * only when one is running or still stopping, so an idle call costs the turn nothing (not even a tick
 * before its first feedback): `const stopping = cancelNextMessageSuggestion(); if (stopping) await stopping;`
 */
export function cancelNextMessageSuggestion(): Promise<void> | null {
  if (!running) return stopping;
  generation++;
  const pending = running;
  running = null;
  const wait: Promise<void> = stopStandalone()
    .then(() => pending.catch(() => {}))
    .finally(() => {
      if (stopping === wait) stopping = null;
    });
  stopping = wait;
  return wait;
}
