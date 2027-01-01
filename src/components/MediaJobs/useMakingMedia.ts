import { useSyncExternalStore } from 'react';
import { videoSeam } from '../../bootstrap/videoSeam';
import { imageGenerationService } from '../../services/imageGenerationService';
import { useChatStore } from '../../stores/chatStore';

const pictureChat = () => {
  const { isGenerating, conversationId } = imageGenerationService.getState();
  return isGenerating ? conversationId : null;
};
const clipChat = () => {
  const clip = videoSeam.job();
  return (clip?.phase === 'running' ? clip.conversationId : null) ?? videoSeam.filmChat();
};
const onPictureChange = (listener: () => void) => imageGenerationService.subscribe(listener);

function useKindMadeIn(conversationId?: string | null): 'image' | 'video' | null {
  const picture = useSyncExternalStore(onPictureChange, pictureChat);
  const clip = useSyncExternalStore(videoSeam.subscribe, clipChat);
  if (!conversationId) return null;
  if (picture === conversationId) return 'image';
  return clip === conversationId ? 'video' : null;
}

/** Is a picture, clip or film of this chat being made? Then the chat shows Stop, and its three-dot loader unless
 *  it is a film: a film's card in the chat shows its own progress. */
export function useMakingMedia(conversationId?: string | null): { making: boolean; loader: boolean } {
  const kind = useKindMadeIn(conversationId);
  return { making: kind !== null, loader: kind === 'image' || (kind === 'video' && videoSeam.filmChat() !== conversationId) };
}

/** What the open chat is making now. Read by every spoken message, so it changes only when that starts or ends. */
export const useMediaKindInProgress = (): 'image' | 'video' | null =>
  useKindMadeIn(useChatStore(s => s.activeConversationId));
