/**
 * The microphone's recordings on disk (Documents/audio-input), and when they go.
 *
 * Every recording is written there. Only a voice note needs its file afterwards: the chat plays it and
 * sync sends it. Dictation needs the words alone, but nothing ever deleted its file, so everything a
 * person dictated stayed on the phone. discardRecording removes one once its words are written, or it was
 * cancelled; unusedRecordings.ts clears what older versions, or a killed app, left behind.
 */
import RNFS from 'react-native-fs';
import { resolveOwnedDocumentPath } from '../utils/resolveDocumentPath';
import logger from '../utils/logger';

/** The recorder's folder in Documents, and how each of its files starts. */
export const RECORDINGS_FOLDER = 'audio-input';
export const RECORDING_PREFIX = 'input_';

export const recordingsDir = (): string => `${RNFS.DocumentDirectoryPath}/${RECORDINGS_FOLDER}`;

/** Delete one recording nobody needs any more. Never anything outside the recorder's own folder. */
export async function discardRecording(path: string | undefined): Promise<void> {
  const own = path ? resolveOwnedDocumentPath(path, recordingsDir()) : null;
  if (!own) return;
  await RNFS.unlink(own).catch(error => logger.warn('[Recordings] not deleted', error));
}
