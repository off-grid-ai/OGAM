import {
  NativeModules,
  PermissionsAndroid,
  Platform,
  Share,
} from 'react-native';
import RNFS from 'react-native-fs';
import { resolveDocumentPath } from '../utils/resolveDocumentPath';

/** One export boundary for app-owned generated media. */
export async function exportGeneratedMedia(
  path: string,
  fileName: string,
  mime: string,
): Promise<void> {
  const source = resolveDocumentPath(path);
  if (Platform.OS === 'ios') {
    await Share.share({ url: `file://${source}` });
    return;
  }
  if (Number(Platform.Version) >= 29) {
    await NativeModules.SyncDownloadsModule.saveFileToDownloads(
      source,
      fileName,
      mime,
    );
    return;
  }
  const permission = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
  );
  if (permission !== PermissionsAndroid.RESULTS.GRANTED)
    throw new Error('Storage permission is required to save the file.');
  if (
    !source.startsWith(`${RNFS.DocumentDirectoryPath}/`) ||
    source.split('/').includes('..') ||
    /[/\\]/.test(fileName)
  ) {
    throw new Error('Invalid media export path.');
  }
  await RNFS.copyFile(source, `${RNFS.DownloadDirectoryPath}/${fileName}`);
}

/**
 * Share app-owned generated media through the system share sheet: iOS shares the file URL, Android
 * hands it to other apps through MediaShareModule's FileProvider (a one-time read grant).
 */
export async function shareGeneratedMedia(path: string, mime: string): Promise<void> {
  const source = resolveDocumentPath(path);
  if (Platform.OS === 'ios') {
    await Share.share({ url: `file://${source}` });
    return;
  }
  await NativeModules.MediaShareModule.shareFile(source, mime);
}

/**
 * The plain picture into the person's photos. iOS opens its own sheet, whose "Save Image" puts it in Photos, and
 * returns null. Android copies it to Pictures/OffgridMobile and returns that place, to tell the person.
 */
export async function saveImageToPhotos(path: string): Promise<string | null> {
  const source = resolveDocumentPath(path);
  if (Platform.OS === 'ios') {
    await Share.share({ url: `file://${source}` });
    return null;
  }
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE, {
    title: 'Storage Permission',
    message: 'App needs access to save images',
    buttonNeutral: 'Ask Later',
    buttonNegative: 'Cancel',
    buttonPositive: 'OK',
  });
  const folder = `${RNFS.ExternalStorageDirectoryPath}/Pictures/OffgridMobile`;
  if (!(await RNFS.exists(folder))) await RNFS.mkdir(folder);
  const fileName = `generated_${new Date().toISOString().replaceAll(/[:.]/g, '-')}.png`;
  await RNFS.copyFile(source, `${folder}/${fileName}`);
  return `Pictures/OffgridMobile/${fileName}`;
}
