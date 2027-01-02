// The phone's inline question for setup changes: the tool asks, its chat shows the card, a tap answers it.
// Stopping the reply answers "no", so a change never waits on nobody. A reply holds the one engine while it
// waits, so when another chat has a question the reply goes on without the answer: the card stays in its
// chat, and a later yes still makes the change.

import { create } from 'zustand';
import type { SetupAsk } from '@offgrid/self-setup';
import { useChatStore } from '../../stores/chatStore';
import logger from '../../utils/logger';

/** A question on a card in its chat. A file change carries its lines and its own words. */
interface PhoneAsk extends SetupAsk {
  diff?: string;
  yes?: string;
  icon?: string;
  /** The chat whose reply asks. Without one the card shows in whichever chat is open. */
  conversationId?: string;
}

interface PendingSetupAsk extends PhoneAsk {
  id: string;
}

interface SetupAskState {
  asks: PendingSetupAsk[];
}

/** `said` is what happened, for the model: what the change reported, or why there is none yet. */
export interface SetupAnswer {
  answer: 'yes' | 'no' | 'open';
  said: string;
}

export const useSetupAsks = create<SetupAskState>(() => ({ asks: [] }));

const waiting = new Map<string, (answer: SetupAnswer['answer']) => void>();
/** Cards whose reply went on without them: what a yes does now. */
const left = new Map<string, () => Promise<void>>();
let nextId = 0;

/** A yes after the reply ended: the change is made, and its chat says what happened. */
async function applyLate(ask: PhoneAsk, apply: () => Promise<string>): Promise<void> {
  const content = await apply().catch((error: unknown) => {
    logger.warn('[SetupAsks] a late yes failed:', error);
    return error instanceof Error ? error.message : String(error);
  });
  if (!ask.conversationId) return;
  useChatStore.getState().addMessage(ask.conversationId, { role: 'assistant', content, isSystemInfo: true });
}

/** Show the card, wait for the person's answer, and make the change on yes. */
export async function askOnPhone(ask: PhoneAsk, apply: () => Promise<string>): Promise<SetupAnswer> {
  if (useSetupAsks.getState().asks.some(open => open.title === ask.title && open.conversationId === ask.conversationId)) {
    return { answer: 'open', said: 'The person already has this card open. Wait for their answer.' };
  }
  nextId += 1;
  const id = `setup-${Date.now()}-${nextId}`;
  const answer = await new Promise<SetupAnswer['answer']>(resolve => {
    waiting.set(id, resolve);
    left.set(id, () => applyLate(ask, apply));
    useSetupAsks.setState(state => ({ asks: [...state.asks, { ...ask, id }] }));
  });
  if (answer === 'yes') return { answer, said: await apply() };
  if (answer === 'no') return { answer, said: 'The person said no. Nothing changed.' };
  return { answer, said: 'The person has not answered the card yet. It stays in this chat, and the change is made when they say yes. Tell them that in one short line.' };
}

/** The person tapped Set it up (true) or Not now (false). False when that card is gone. */
export function answerSetupAsk(id: string, yes: boolean): boolean {
  const late = left.get(id);
  if (!late) return false;
  const resolve = waiting.get(id);
  waiting.delete(id);
  left.delete(id);
  useSetupAsks.setState(state => ({ asks: state.asks.filter(a => a.id !== id) }));
  if (resolve) resolve(yes ? 'yes' : 'no');
  else if (yes) late().catch(() => undefined);
  return true;
}

/** The reply stopped: every card it still waits on answers no. */
export function declineSetupAsks(): void {
  for (const id of [...waiting.keys()]) answerSetupAsk(id, false);
}

/** Another chat needs the engine: this chat's reply goes on, and its cards stay for the person. */
export function leaveSetupAsks(conversationId: string): void {
  for (const ask of useSetupAsks.getState().asks) {
    if (ask.conversationId !== conversationId) continue;
    waiting.get(ask.id)?.('open');
    waiting.delete(ask.id);
  }
}
