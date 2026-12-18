// The phone's inline question for setup changes: the tool asks, the open chat shows the card, a tap
// answers it. Stopping the reply answers "no", so a change never waits on nobody.

import { create } from 'zustand';
import type { SetupAsk } from '@offgrid/self-setup';

/** A question on a card in the open chat. A file change carries its lines and its own words. */
interface PhoneAsk extends SetupAsk {
  diff?: string;
  yes?: string;
  icon?: string;
}

interface PendingSetupAsk extends PhoneAsk {
  id: string;
}

interface SetupAskState {
  asks: PendingSetupAsk[];
}

export const useSetupAsks = create<SetupAskState>(() => ({ asks: [] }));

const waiting = new Map<string, (yes: boolean) => void>();
let nextId = 0;

/** Show the card and wait for the person's answer: true is yes. */
export function askOnPhone(ask: PhoneAsk): Promise<boolean> {
  nextId += 1;
  const id = `setup-${Date.now()}-${nextId}`;
  return new Promise<boolean>(resolve => {
    waiting.set(id, resolve);
    useSetupAsks.setState(state => ({ asks: [...state.asks, { ...ask, id }] }));
  });
}

/** The person tapped Set it up (true) or Not now (false). False when that card is gone. */
export function answerSetupAsk(id: string, yes: boolean): boolean {
  const resolve = waiting.get(id);
  if (!resolve) return false;
  waiting.delete(id);
  useSetupAsks.setState(state => ({ asks: state.asks.filter(a => a.id !== id) }));
  resolve(yes);
  return true;
}

/** The reply stopped: every open card answers no. */
export function declineSetupAsks(): void {
  for (const id of waiting.keys()) answerSetupAsk(id, false);
}
