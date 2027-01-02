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
/** The clip a chat asked for. A film's own clips carry no chat. */
const clipId = () => {
  const clip = videoSeam.job();
  return clip?.phase === 'running' && clip.conversationId ? clip.id ?? null : null;
};
const onPictureChange = (listener: () => void) => imageGenerationService.subscribe(listener);

function useKindMadeIn(conversationId?: string | null): 'image' | 'video' | null {
  const picture = useSyncExternalStore(onPictureChange, pictureChat);
  const clip = useSyncExternalStore(videoSeam.subscribe, clipChat);
  if (!conversationId) return null;
  if (picture === conversationId) return 'image';
  return clip === conversationId ? 'video' : null;
}

/** Is a picture, clip or film of this chat being made? Then the chat shows Stop. A picture has the three-dot loader,
 *  a clip its card (`clip`, the job it shows). A film's card is in the chat already. */
export function useMakingMedia(conversationId?: string | null): { making: boolean; loader: boolean; clip: string | null } {
  const kind = useKindMadeIn(conversationId);
  const clip = useSyncExternalStore(videoSeam.subscribe, clipId);
  return { making: kind !== null, loader: kind === 'image', clip: kind === 'video' ? clip : null };
}

/** What the open chat is making now. Read by every spoken message, so it changes only when that starts or ends. */
export const useMediaKindInProgress = (): 'image' | 'video' | null =>
  useKindMadeIn(useChatStore(s => s.activeConversationId));
