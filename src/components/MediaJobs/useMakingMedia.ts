import { useSyncExternalStore } from 'react';
import { videoSeam } from '../../bootstrap/videoSeam';
import { imageGenerationService } from '../../services/imageGenerationService';
import { useChatStore } from '../../stores/chatStore';
import { useMediaJobs } from './useMediaJobs';

/** Is a picture or clip of this chat being made? Then the chat shows its three-dot loader; the header has the details. */
export function useMakingMedia(conversationId?: string | null): boolean {
  const { image, video } = useMediaJobs(conversationId);
  return !!conversationId && (image?.state.conversationId === conversationId || video?.conversationId === conversationId);
}

const pictureChat = () => {
  const { isGenerating, conversationId } = imageGenerationService.getState();
  return isGenerating ? conversationId : null;
};
const clipChat = () => {
  const clip = videoSeam.job();
  return clip?.phase === 'running' ? clip.conversationId ?? null : null;
};
const onPictureChange = (listener: () => void) => imageGenerationService.subscribe(listener);

/** What the open chat is making now. Read by every spoken message, so it changes only when that starts or ends. */
export function useMediaKindInProgress(): 'image' | 'video' | null {
  const openChat = useChatStore(s => s.activeConversationId);
  const picture = useSyncExternalStore(onPictureChange, pictureChat);
  const clip = useSyncExternalStore(videoSeam.subscribe, clipChat);
  if (!openChat) return null;
  if (picture === openChat) return 'image';
  return clip === openChat ? 'video' : null;
}
