/**
 * Downloads that have started and not ended, kept on the phone so one that finishes after the app was closed still
 * reports. In December 2026, 43% of Android downloads never reported an end. Only what the events carry is kept:
 * the public model id, its size and when it began.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ignore } from './values';

const KEY = 'offgrid.analytics.openDownloads';
/** An attempt older than this is given up on: nothing will report it. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

export interface OpenDownload<Facts> {
  facts: Facts;
  startedAt: number;
  /** The properties its start was sent with. */
  props: Record<string, unknown>;
}

export function saveOpenDownloads<Facts>(open: ReadonlyMap<string, OpenDownload<Facts>>): void {
  const op = open.size === 0 ? AsyncStorage.removeItem(KEY) : AsyncStorage.setItem(KEY, JSON.stringify([...open]));
  op.catch(ignore);
}

export async function readOpenDownloads<Facts>(now: number): Promise<Array<[string, OpenDownload<Facts>]>> {
  try {
    const parsed: unknown = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return (parsed as Array<[string, OpenDownload<Facts>]>).filter(
      ([key, entry]) => typeof key === 'string' && !!entry?.facts && !!entry.props && now - entry.startedAt < KEEP_MS,
    );
  } catch {
    return [];
  }
}
