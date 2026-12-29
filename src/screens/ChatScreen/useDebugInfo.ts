import { useEffect, useState } from 'react';
import { llmService } from '../../services';
import type { DebugInfo, Message } from '../../types';

/** What the last local turn sent, kept so the debug sheet can describe it. */
export type SentPrompt = { systemPrompt: string; messages: Message[] };

/** The debug sheet's numbers. The engine counts the whole prompt for them, so only an open sheet asks. */
export function useDebugInfo(sent: SentPrompt | null, open: boolean): DebugInfo | null {
  const [info, setInfo] = useState<DebugInfo | null>(null);
  useEffect(() => {
    setInfo(null);
    if (!open || !sent) return;
    let current = true;
    llmService
      .getContextDebugInfo(sent.messages)
      .then(context => { if (current) setInfo({ systemPrompt: sent.systemPrompt, ...context }); })
      .catch(() => {});
    return () => { current = false; };
  }, [sent, open]);
  return info;
}
