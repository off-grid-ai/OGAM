import type { QueueView } from '../../components/ChatInput/Toolbar';
import type { GenerationState, QueuedMessage } from '../../services/generationService';
import { waitingForConnection, type ArrivingChatModel } from '../../services/arrivingChatModel';

/** What a waiting message says while its model downloads, is paused, or stopped. */
export function waitingLabel(model: ArrivingChatModel): string {
  if (model.noSpace) return `Not enough space for ${model.name}`;
  if (model.failed) return `${model.name} stopped downloading`;
  if (model.heldBytes) return `Sends once ${model.name} is downloaded`;
  const waiting = waitingForConnection(model);
  if (waiting) return waiting;
  const percent = Math.round(model.progress * 100);
  return model.paused
    ? `Paused at ${percent}% · sends when ${model.name} is ready`
    : `${percent}% · sends when ${model.name} is ready`;
}

/** What a waiting message says when its download is gone and no chat model is chosen. */
const PICK_MODEL_LABEL = 'Pick a chat model to send';

/** The queue as one chat shows it: only the messages written in that chat. */
export function chatQueueView(
  queued: readonly QueuedMessage[],
  hold: GenerationState['queueHold'],
  conversationId: string | null,
  /** The first chat model on its way, which messages sent before it arrives wait for. */
  arriving?: ArrivingChatModel | null,
  /** A chat model is chosen: waiting messages are on their way out. */
  hasChatModel = false,
): QueueView {
  const mine = conversationId ? queued.filter(message => message.conversationId === conversationId) : [];
  const waits = mine.some(message => message.waitsForModel);
  // The download they waited for is gone: they stay, and the row asks for a model.
  const waiting = !waits || hasChatModel ? undefined
    : arriving ? { label: waitingLabel(arriving), failed: arriving.failed }
      : { label: PICK_MODEL_LABEL, failed: false, pick: true };
  return {
    items: mine.map(({ id, text, now }) => ({ id, text, now })),
    hold,
    ...(waiting ? { waiting } : {}),
  };
}
