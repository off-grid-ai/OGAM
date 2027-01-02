import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, ChatMessage } from '../../components';
import Icon from 'react-native-vector-icons/Feather';
import { ThinkingIndicator } from '../../components/ThinkingIndicator';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { useTheme } from '../../theme';
import { parseModelOutput, prepareMessageForSpeech } from '../../utils/messageContent';
import { DocumentCitation, Message } from '../../types';
import { useChatStore, useUiModeStore } from '../../stores';
import { getSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { ChatMessageItem } from './useChatScreen';

type MessageRendererProps = {
  item: Message | ChatMessageItem;
  index: number;
  displayMessagesLength: number;
  animateLastN: number;
  imageModelLoaded: boolean;
  isStreaming: boolean;
  isGeneratingImage: boolean;
  /** The picture being made is this chat's. */
  isPictureHere?: boolean;
  /** Any reply is being made for this chat (loading, thinking, streaming, compacting). */
  isBusy?: boolean;
  /** This question ends the chat with no answer (see utils/unansweredQuestion). */
  showTryAgain?: boolean;
  /** That this question's picture or clip failed, and why; its ways on (free memory, run anyway) are in the media sheet. */
  mediaFailure?: string | null;
  /** The way on from that failure: its own step, else the media sheet's options. */
  mediaAction?: { label: string; onPress: () => void };
  /** Said when it was stopped, with nothing to look into. */
  stoppedNote?: string | null;
  showGenerationDetails: boolean;
  onCopy: (content: string) => void;
  onRetry: (message: Message) => void;
  /** Ask for this answer again from a smarter model; only the newest answer from a small one has it. */
  onTrySmarter?: (message: Message) => void;
  onSelectVersion?: (message: Message, direction: -1 | 1) => void;
  onEdit: (message: Message, newContent: string) => void;
  onTranscribeAgain?: (
    message: Message,
    attachment: NonNullable<Message['attachments']>[number],
  ) => Promise<void>;
  onGenerateImage: (prompt: string) => void;
  onImagePress: (uri: string) => void;
  onCitationPress?: (source: DocumentCitation) => void;
};

const MessageRendererInner: React.FC<MessageRendererProps> = props => {
  const {
    item,
    index,
    displayMessagesLength,
    animateLastN,
    imageModelLoaded,
    isStreaming,
    isGeneratingImage,
    isPictureHere,
    isBusy,
    showTryAgain,
    mediaFailure,
    mediaAction,
    stoppedNote,
    showGenerationDetails,
    onCopy,
    onRetry,
    onTrySmarter,
    onSelectVersion,
    onEdit,
    onTranscribeAgain,
    onGenerateImage,
    onImagePress,
    onCitationPress,
  } = props;

  const interfaceMode = useUiModeStore(s => s.interfaceMode);
  const msg = item as Message;
  // A question left with no answer (the reply failed or was cut off) gets a visible
  // way to ask again, not only "Resend" behind the message menu.
  const unanswered =
    showTryAgain === true &&
    !isStreaming &&
    !isBusy &&
    !isGeneratingImage;
  const { colors } = useTheme();
  const withRetry = (node: React.ReactElement) =>
    unanswered ? (
      <View>
        {node}
        {mediaFailure ? (
          <Text style={[styles.why, { color: colors.textSecondary }]} testID="unanswered-media-failure">{mediaFailure}</Text>
        ) : null}
        {stoppedNote ? (
          <Text style={[styles.why, { color: colors.textSecondary }]} testID="unanswered-stopped">{stoppedNote}</Text>
        ) : null}
        <View style={styles.retry}>
          {mediaFailure && mediaAction ? (
            <Button title={mediaAction.label} variant="ghost" size="small" onPress={mediaAction.onPress} testID="unanswered-media-options" />
          ) : null}
          <Button
            title="Try again"
            variant="ghost"
            size="small"
            onPress={() => onRetry(msg)}
            testID="unanswered-retry"
          />
        </View>
      </View>
    ) : (
      node
    );
  // A row fades in once. The list is one row longer while a finished reply is being saved, so the reply
  // stops being the newest row and then is again: wrapping it anew blanked it and faded it back in.
  const isNewest =
    animateLastN > 0 && index >= displayMessagesLength - animateLastN;
  const [animateEntry, setAnimateEntry] = React.useState(isNewest);
  if (isNewest && !animateEntry) setAnimateEntry(true);
  const isStreamingThis =
    item.id === 'streaming' ||
    item.isStreaming === true ||
    (isPictureHere &&
      item.role === 'assistant' &&
      index === displayMessagesLength - 1);
  const statusText = (item as ChatMessageItem).statusText;
  const suppressMessageBubble = (item as ChatMessageItem).suppressMessageBubble;
  const supportingContext = (item as ChatMessageItem).supportingContext;

  // Audio mode: the pro audio feature owns the whole message presentation
  // (user/assistant bubbles, thinking, streaming). Free builds never reach
  // this branch (interfaceMode stays 'chat').
  const AudioMessage = getSlot(SLOTS.messageAudioMode);
  if (interfaceMode === 'audio' && AudioMessage) {
    const audioMessage = (
      <AudioMessage
        msg={msg}
        supportingContext={supportingContext}
        isStreamingThis={isStreamingThis}
        shouldAnimate={animateEntry}
        showGenerationDetails={showGenerationDetails}
        onCopy={onCopy}
        onRetry={onRetry}
        onEdit={onEdit}
        onTranscribeAgain={onTranscribeAgain}
        onGenerateImage={onGenerateImage}
        onImagePress={onImagePress}
      />
    );
    return statusText ? (
      <View>
        {!suppressMessageBubble && audioMessage}
        <View style={styles.remoteStatus}>
          <ThinkingIndicator text={statusText} />
        </View>
      </View>
    ) : (
      withRetry(audioMessage)
    );
  }

  // Chat Mode: the speak button (pro slot) lives in the meta row.
  const Speak = getSlot(SLOTS.messageSpeakButton);
  const isPlainAssistant =
    msg.role === 'assistant' && !msg.isSystemInfo && !msg.toolCalls?.length;
  // No speaker on an in-progress reply (streaming, or the thinking/loading dots).
  const ttsMeta =
    isPlainAssistant &&
    !isStreamingThis &&
    !(msg as Message).isThinking &&
    Speak ? (
      <Speak text={prepareMessageForSpeech(msg.content)} messageId={msg.id} />
    ) : undefined;

  const message = (
    <ChatMessage
      message={msg}
      supportingContext={supportingContext}
      isStreaming={isStreamingThis}
      onCopy={onCopy}
      onRetry={onRetry}
      onSelectVersion={onSelectVersion}
      onEdit={onEdit}
      onTranscribeAgain={onTranscribeAgain}
      onGenerateImage={onGenerateImage}
      onImagePress={onImagePress}
      onCitationPress={onCitationPress}
      canGenerateImage={imageModelLoaded && !isStreaming && !isGeneratingImage}
      showGenerationDetails={showGenerationDetails}
      animateEntry={animateEntry}
      metaExtra={ttsMeta}
    />
  );
  return statusText ? (
    <View>
      {!suppressMessageBubble && message}
      <View style={styles.remoteStatus}>
        <ThinkingIndicator text={statusText} />
      </View>
    </View>
  ) : (
    // One shape with and without the button: a different one would mount the reply again and fade it back in.
    withRetry(
      <>
        {message}
        {onTrySmarter ? (
          <View style={styles.smarter}>
            <Button title="Try this with a smarter model" variant="ghost" size="small" icon={<Icon name="trending-up" size={16} color={colors.primary} />} onPress={() => onTrySmarter(msg)} testID="try-smarter" />
          </View>
        ) : null}
      </>
    )
  );
};

const styles = StyleSheet.create({
  smarter: { alignSelf: 'flex-start', marginLeft: SPACING.md },
  remoteStatus: {
    marginLeft: SPACING.xl,
    marginTop: SPACING.md,
  },
  retry: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginRight: SPACING.lg,
  },
  why: {
    ...TYPOGRAPHY.bodySmall,
    alignSelf: 'flex-end',
    textAlign: 'right',
    marginHorizontal: SPACING.lg,
  },
});

/**
 * Memoized so a ChatScreen re-render (a streaming token, a focus after returning from
 * the document picker, a keyboard event, any unrelated store tick) does NOT re-render
 * and re-parse the markdown of every message — the cause of the chat-screen freeze
 * (unresponsive until you leave + re-enter). getDisplayMessages returns
 * [...allMessages, streamingItem], so the historical message objects keep stable refs
 * across renders; only the 'streaming'/'thinking' item is a new object per token, so
 * only IT re-renders while the rest skip.
 *
 * The on* callbacks are recreated every parent render (defined inline in useChatScreen)
 * and are deliberately NOT compared: within a conversation they are behaviorally stable,
 * and a conversation switch replaces every message object (item ref changes → re-render
 * with fresh handlers). Comparing them would defeat the memo entirely.
 */
export function messageRendererPropsEqual(
  prev: MessageRendererProps,
  next: MessageRendererProps,
): boolean {
  return (
    prev.item === next.item &&
    prev.index === next.index &&
    prev.displayMessagesLength === next.displayMessagesLength &&
    prev.animateLastN === next.animateLastN &&
    prev.imageModelLoaded === next.imageModelLoaded &&
    prev.isStreaming === next.isStreaming &&
    prev.isGeneratingImage === next.isGeneratingImage &&
    prev.isPictureHere === next.isPictureHere &&
    prev.isBusy === next.isBusy &&
    prev.showTryAgain === next.showTryAgain &&
    !prev.onTrySmarter === !next.onTrySmarter &&
    prev.mediaFailure === next.mediaFailure &&
    prev.mediaAction?.label === next.mediaAction?.label &&
    prev.stoppedNote === next.stoppedNote &&
    prev.showGenerationDetails === next.showGenerationDetails
  );
}

const StableMessageRenderer = React.memo(
  MessageRendererInner,
  messageRendererPropsEqual,
);

// One component for a live and a saved reply: two would mount the row again as the reply ends.
const MessageRendererDispatch: React.FC<MessageRendererProps> = props => {
  const live = props.item.id === 'streaming';
  const content = useChatStore(state => (live ? state.streamingMessage : ''));
  const reasoningContent = useChatStore(state =>
    live ? state.streamingReasoningContent : '',
  );
  const item = React.useMemo(() => {
    if (!live) return props.item;
    if (props.item.timeline?.length) {
      const current = parseModelOutput(content, reasoningContent);
      return {
        ...props.item,
        content: current.answer,
        timeline: current.reasoning
          ? [...(props.item.timeline ?? []), { kind: 'thinking' as const, text: current.reasoning }]
          : props.item.timeline,
      };
    }
    return {
      ...props.item,
      content,
      reasoningContent: reasoningContent || undefined,
    };
  }, [live, props.item, content, reasoningContent]);
  return <StableMessageRenderer {...props} item={item} />;
};

export const MessageRenderer = React.memo(
  MessageRendererDispatch,
  messageRendererPropsEqual,
);
