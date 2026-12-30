import { useCallback, useEffect, useRef, useState } from 'react';
import { generationSession } from '../../services/generationSession';

/** How long after a reply ends that a tap on Stop's spot is still taken as the Stop tap. */
export const STOP_TAP_GRACE_MS = 2000;
/** How long after Send leaves the spot that a tap there is still taken as a second tap on Send. */
export const SEND_TAP_GRACE_MS = 600;

/**
 * Send, Stop and the mic share one spot: when a reply ends, or a message goes out, the mic takes the
 * other's place. A Stop tap that lands just after the reply ended, or the second of a double tap on
 * Send, used to start recording, or flip the composer into "Tap mic to stop" (hand tests 16-20). For
 * the grace after either leaves the mic rests: it is disabled, so a tap there changes nothing at all,
 * and its start is guarded as well.
 *
 * A reply's end comes from the generation session (it owns when a turn ends) as well as from what this
 * composer saw: the composer can remount as a reply ends, and a remount forgot the moment Stop left.
 *
 * A reply that starts at once puts Stop, not the mic, in Send's place: `sendJustLeft` lets Stop ignore
 * the second of a double tap, which used to end the reply it had just asked for.
 */
export function useStopTapGuard<A extends unknown[]>(
  isGenerating: boolean | undefined,
  start: (...args: A) => unknown,
  sendShown = false,
  now: () => number = Date.now,
): { start: (...args: A) => void; resting: boolean; sendJustLeft: () => boolean } {
  const stopLeftAt = useRef(-Infinity);
  const sendLeftAt = useRef(-Infinity);
  const wasGenerating = useRef(!!isGenerating);
  const sendWasShown = useRef(sendShown);
  const sendJustLeft = useCallback(() => now() - sendLeftAt.current < SEND_TAP_GRACE_MS, [now]);
  const restLeft = useCallback(() => {
    const replyEndedAt = Math.max(generationSession.lastEndedAt() ?? -Infinity, stopLeftAt.current);
    return Math.max(replyEndedAt + STOP_TAP_GRACE_MS, sendLeftAt.current + SEND_TAP_GRACE_MS) - now();
  }, [now]);
  const [resting, setResting] = useState(() => restLeft() > 0);

  useEffect(() => {
    if (wasGenerating.current && !isGenerating) stopLeftAt.current = now();
    if (sendWasShown.current && !sendShown) sendLeftAt.current = now();
    wasGenerating.current = !!isGenerating;
    sendWasShown.current = sendShown;
    const left = restLeft();
    if (isGenerating || left <= 0) {
      setResting(false);
      return undefined;
    }
    setResting(true);
    const timer = setTimeout(() => setResting(false), left);
    return () => clearTimeout(timer);
  }, [isGenerating, sendShown, now, restLeft]);

  const guarded = useCallback(
    (...args: A) => {
      if (restLeft() > 0) return;
      start(...args);
    },
    [start, restLeft],
  );
  return { start: guarded, resting, sendJustLeft };
}
