import { PROMPT_ENHANCEMENT_REASONING_LABEL } from '@offgrid/sync';
import type { Message } from '../types';

const PROMPT_CARD = `<think>__LABEL:${PROMPT_ENHANCEMENT_REASONING_LABEL}__`;

/** The card with your rewritten picture prompt comes before the picture: on its own it answers nothing. */
function isPromptCard(message: Message): boolean {
  return Boolean(message.role === 'assistant' && message.content?.startsWith(PROMPT_CARD) &&
    !message.attachments?.length && !message.isStreaming && !message.isThinking);
}

/** A reply the person can see: words, a picture or video, or tool work still on screen. */
function hasVisibleReply(message: Message): boolean {
  return Boolean(
    message.content?.trim() ||
      message.attachments?.length ||
      message.toolArtifacts?.length ||
      message.isStreaming ||
      message.isThinking,
  );
}

/**
 * The id of the question that ends the chat with no answer, or undefined.
 *
 * A question has no answer when nothing follows it, or when only an empty reply follows it
 * (Stop before the first word saves one). Either way the person needs a visible way to ask again.
 */
export function unansweredQuestionId(messages: readonly Message[]): string | undefined {
  // Notes the app adds ("Model loaded: …") are not replies; a question before one is still unanswered.
  const turns = messages.filter(message => !message.isSystemInfo && !isPromptCard(message));
  const last = turns.at(-1);
  if (!last) return undefined;
  if (last.role === 'user') return last.id;
  const before = turns.at(-2);
  if (last.role === 'assistant' && before?.role === 'user' && !hasVisibleReply(last)) return before.id;
  return undefined;
}

/** A picture or clip that ended with no failure to show was stopped: say so, or only "Try again" is left. */
export function stoppedMediaNote(question: Message | undefined): string | null {
  if (question?.turnKind === 'image') return 'Picture stopped.';
  if (question?.turnKind === 'video') return 'Clip stopped.';
  return null;
}
