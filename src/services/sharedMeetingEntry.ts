// A meeting someone shared: offgrid://meeting/<id>/#<key>, from "Open in Off Grid AI" on the meeting's
// page. It opens Meetings (Pro), which offers to add it. Nothing is fetched here: opening the link uses
// up one of its opens, and any web page can hand one over.
//
// The link holds the key to the meeting, so it stays in memory: never in navigation params (screens and
// crash reports read those), storage or a log.

import { Linking } from 'react-native';
import { parseRecordingShareAppLink } from '@offgrid/sync';
import { useAppStore } from '../stores/appStore';
import { selectHasProAccess } from '../stores/proAccessSlice';

interface MeetingNavigator {
  isReady(): boolean;
  navigate(name: string, params?: object): void;
  hasRoute(name: string): boolean;
}

let waiting: string | null = null;
const listeners = new Set<() => void>();

/** The link that waits to be offered. */
export const incomingMeetingLink = (): string | null => waiting;

export function onIncomingMeetingLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A link to offer, or null once it was added or turned down. */
export function setIncomingMeetingLink(link: string | null): void {
  waiting = link;
  for (const listener of listeners) listener();
}

/** A link that arrived before there was a screen to open it on. */
let openWhenReady: (() => void) | null = null;

/** The screens are up (again, after an unlock): open the link that waited for them, once. */
export function openPendingSharedMeeting(): void {
  openWhenReady?.();
}

/** Watch for shared meetings, on start and while the app runs. */
export function startSharedMeetingEntry(navigator: MeetingNavigator): () => void {
  const open = (): void => {
    // The screens come up once Pro has loaded and the app is unlocked: openPendingSharedMeeting comes back then.
    if (!navigator.isReady()) {
      openWhenReady = open;
      return;
    }
    openWhenReady = null;
    const store = useAppStore.getState();
    const hasPro = selectHasProAccess(store) || store.isProActive;
    // Without Pro, the page that says what Pro does. The link waits: Meetings offers it after that.
    navigator.navigate(hasPro && navigator.hasRoute('Meetings') ? 'Meetings' : 'ProDetail');
  };
  const take = (url: string | null): void => {
    if (!url || !parseRecordingShareAppLink(url)) return;
    setIncomingMeetingLink(url);
    open();
  };
  const sub = Linking.addEventListener('url', ({ url }) => take(url));
  Linking.getInitialURL()
    .then(take)
    .catch(() => undefined);
  return () => {
    sub.remove();
    openWhenReady = null;
  };
}
