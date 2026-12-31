import { useMediaJobs } from './useMediaJobs';

/** Is a picture or clip of this chat being made? Then the chat shows its three-dot loader; the header has the details. */
export function useMakingMedia(conversationId?: string | null): boolean {
  const { image, video } = useMediaJobs(conversationId);
  return !!conversationId && (image?.state.conversationId === conversationId || video?.conversationId === conversationId);
}
