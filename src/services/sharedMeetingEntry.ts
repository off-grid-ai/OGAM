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

/** How often, and how many times, to look again while the app starts. */
const LOOK_MS = 250;
const LOOKS = 80;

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

/** Watch for shared meetings, on start and while the app runs. */
export function startSharedMeetingEntry(navigator: MeetingNavigator): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Opened from cold, the screens and Pro mount a moment after the link arrives.
  const open = (looks: number): void => {
    clearTimeout(timer);
    const ready = navigator.isReady();
    if (ready && navigator.hasRoute('Meetings')) {
      const store = useAppStore.getState();
      // Without Pro, the page that says what Pro does. The link waits: Meetings offers it after that.
      navigator.navigate(selectHasProAccess(store) || store.isProActive ? 'Meetings' : 'ProDetail');
    } else if (looks < LOOKS) {
      timer = setTimeout(() => open(looks + 1), LOOK_MS);
    } else if (ready) {
      navigator.navigate('ProDetail');
    }
  };
  const take = (url: string | null): void => {
    if (!url || !parseRecordingShareAppLink(url)) return;
    setIncomingMeetingLink(url);
    open(0);
  };
  const sub = Linking.addEventListener('url', ({ url }) => take(url));
  Linking.getInitialURL()
    .then(take)
    .catch(() => undefined);
  return () => {
    sub.remove();
    clearTimeout(timer);
  };
}
