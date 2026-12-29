import { Dispatch, SetStateAction } from 'react';
import { AlertState, showAlert } from '../../components';
import { saveImageToPhotos } from '../../services/exportGeneratedMedia';
import logger from '../../utils/logger';

export async function saveImageToGallery(
  viewerImageUri: string | null,
  setAlertState: Dispatch<SetStateAction<AlertState>>,
): Promise<void> {
  if (!viewerImageUri) return;
  try {
    const savedTo = await saveImageToPhotos(viewerImageUri.replace('file://', ''));
    if (savedTo) setAlertState(showAlert('Image Saved', `Saved to ${savedTo}`));
  } catch (error: any) {
    logger.error('[ChatScreen] Failed to save image:', error);
    setAlertState(showAlert('Error', `Failed to save image: ${error?.message || 'Unknown error'}`));
  }
}
