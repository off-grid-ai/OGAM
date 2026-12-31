/** The one-time clean-up of recordings left on disk by older versions, or by an app killed mid-dictation. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import { useChatStore } from '../stores/chatStore';
import { unreadableKey } from '../utils/chunkedStorage';
import logger from '../utils/logger';
import { generationService } from './generationService';
import { discardRecording, RECORDING_PREFIX, recordingsDir } from './recordings';

/** Recordings of this launch belong to whoever is making them. */
const launchedAt = Date.now();

/** What tells one recording from every other: when it began, in milliseconds. Digits, so no encoding of a path hides it. */
const MARK = new RegExp(`^${RECORDING_PREFIX}\\d{13}`);

/**
 * Delete the recordings of earlier launches that nothing points to. A file stays when its mark appears
 * anywhere in what the app has saved (chats, waiting questions, sync's own lists) or holds in memory now.
 * If any of that cannot be read, nothing is deleted: the next launch tries again.
 */
export async function clearUnusedRecordings(before: number = launchedAt): Promise<void> {
  try {
    if (!(await RNFS.exists(recordingsDir()))) return;
    let unused = (await RNFS.readDir(recordingsDir()))
      .filter(file => file.isFile() && !!file.mtime && file.mtime.getTime() < before)
      .flatMap(file => { const mark = MARK.exec(file.name)?.[0]; return mark ? [{ mark, path: file.path }] : []; });
    if (unused.length === 0) return;
    await chatsLoaded();
    const keepNamedIn = (text: string) => { unused = unused.filter(({ mark }) => !text.includes(mark)); };
    await eachSavedText(keepNamedIn);
    // Last, with no wait before the delete: a message sent meanwhile is in here.
    for (const chat of useChatStore.getState().conversations) keepNamedIn(JSON.stringify(chat));
    keepNamedIn(JSON.stringify(generationService.getState()));
    await Promise.all(unused.map(({ path }) => discardRecording(path)));
    logger.log(`[Recordings] cleared ${unused.length} recording(s) nothing points to`);
  } catch (error) {
    logger.warn('[Recordings] nothing cleared:', error);
  }
}

/** Resolves once the saved chats are in memory; never, while they cannot be read. */
function chatsLoaded(): Promise<void> {
  if (useChatStore.persist.hasHydrated()) return Promise.resolve();
  return new Promise(resolve => { useChatStore.persist.onFinishHydration(() => resolve()); });
}

/** Longer than any mark. */
const OVERLAP = 64;

/**
 * Everything the app has saved, one value at a time. A large value is saved in numbered parts
 * (utils/chunkedStorage), so each text starts with the end of the one before: a mark cut in two is whole.
 */
async function eachSavedText(visit: (text: string) => void): Promise<void> {
  const keys = [...(await AsyncStorage.getAllKeys())].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  // Chats that could not be read were kept aside, maybe with a part missing: they can point to any file.
  if (keys.some(key => key.endsWith(unreadableKey('')))) throw new Error('some saved chats cannot be read');
  let end = '';
  for (const key of keys) {
    // One at a time on purpose: all of it at once is the whole chat history twice in memory.
    const value = await AsyncStorage.getItem(key); // NOSONAR
    if (value === null) throw new Error(`${key} changed while it was read`);
    visit(end + value);
    end = value.slice(-OVERLAP);
  }
}
