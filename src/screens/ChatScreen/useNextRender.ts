import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Waits for the screen's next render and gives what `latest` holds then. It asks for that render itself: the
 * one a model load ends in may already have happened, and then "Load Anyway" loaded the model and the message
 * was never sent (OnePlus, 30 Dec 2026).
 */
export function useNextRender<T>(latest: RefObject<T | null>): () => Promise<T> {
  const [waiters] = useState<Array<() => void>>(() => []);
  const goneRef = useRef(false);
  const [, askForRender] = useState(0);
  useEffect(() => { waiters.splice(0).forEach(resolve => resolve()); });
  // A closed screen renders no more: whoever waits, or asks later, gets the last values.
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      waiters.splice(0).forEach(resolve => resolve());
    };
  }, [waiters]);
  return useCallback(() => new Promise<T>(resolve => {
    const give = () => resolve(latest.current as T);
    if (goneRef.current) { give(); return; }
    waiters.push(give);
    askForRender(n => n + 1);
  }), [latest, waiters]);
}
