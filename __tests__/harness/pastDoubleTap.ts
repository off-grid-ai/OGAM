import { SEND_TAP_GRACE_MS } from '../../src/components/ChatInput/useStopTapGuard';

/** Stop ignores the second of a double tap on Send. Wait that out before a Stop the user means. */
export const pastDoubleTap = () => new Promise<void>(resolve => setTimeout(resolve, SEND_TAP_GRACE_MS + 50));
