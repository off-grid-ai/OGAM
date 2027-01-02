import { useAppStore } from '../../stores';
import { shareReplyCard } from '../../services/shareCard';
import { videoGenerationMeta } from '../../utils/modelHelpers';
import React, { useEffect, useState } from 'react';
import { View, Text, Clipboard, Keyboard } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import type { StyleProp, ViewStyle } from 'react-native';
import { useTheme, useThemedStyles } from '../../theme';
import { callHook, HOOKS } from '../../bootstrap/hookRegistry';
import Icon from 'react-native-vector-icons/Feather';
import {
  showAlert,
  hideAlert,
  AlertState,
  initialAlertState,
} from '../CustomAlert';
import { AnimatedEntry } from '../AnimatedEntry';
import { Accordion } from '../Accordion';
import { ThinkingIndicator } from '../ThinkingIndicator';
import { triggerHaptic } from '../../utils/haptics';
import { typedText } from '../../utils/typedText';
import { createStyles } from './styles';
import { MessageAttachments } from './components/MessageAttachments';
import { useSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { MessageContent } from './components/MessageContent';
import { TurnDetails, TurnDetailsToggle } from './components/GenerationMeta';
import { MessageOverlays } from './components/MessageOverlays';
import { MarkdownText } from '../MarkdownText';
import { formatTime, formatDuration, buildMessageData } from './utils';
import { RestyleButton } from '../MediaStyles/RestyleButton';
import { mediaStyle } from '@offgrid/models';
import { useChatStore } from '../../stores/chatStore';
import { ThinkingBlock } from './components/ThinkingBlock';
import {
  ToolResultMessage,
  ToolCallMessage,
  SystemInfoMessage,
  SyncedToolArtifacts,
  failedSearch,
} from './components/ToolMessages';
import type { ChatMessageProps } from './types';
import type { Message } from '../../types';
import { isSupportingChatContext } from '@offgrid/sync';
import { VersionSwitcher } from './components/VersionSwitcher';
import { messageAction } from '../../services/analytics/analytics';

type MetaRowProps = {
  message: Message;
  styles: ReturnType<typeof createStyles>;
  isStreaming?: boolean;
  showActions: boolean;
  onMenuOpen: () => void;
  metaExtra?: React.ReactNode;
};

/** A picture this chat made, as opposed to one the person attached. */
function isChatGeneratedImage(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    !!message.attachments?.some(attachment => attachment.type === 'image') &&
    /^Generated image for:/i.test(message.content.trim())
  );
}

/** The style a picture or clip turn was made with, by its shared name. */
function turnStyleName(message: Message): string | undefined {
  if (!message.mediaStyleId || (message.turnKind !== 'image' && message.turnKind !== 'video')) return undefined;
  return mediaStyle(message.turnKind, message.mediaStyleId)?.name;
}

const ImageRestyle: React.FC<{ show: boolean; conversationId: string | null; messageId: string }> = ({
  show,
  conversationId,
  messageId,
}) => (show && conversationId ? <RestyleButton kind="image" conversationId={conversationId} messageId={messageId} /> : null);

const MessageMetaRow: React.FC<MetaRowProps> = ({
  message,
  styles,
  isStreaming,
  showActions,
  onMenuOpen,
  metaExtra,
}) => (
  <View testID="message-meta-row" style={styles.metaRow}>
    <Text style={styles.timestamp}>{formatTime(message.timestamp)}</Text>
    {turnStyleName(message) ? (
      <Text testID="message-style" style={styles.timestamp}>{turnStyleName(message)}</Text>
    ) : null}
    {message.generationTimeMs != null && message.role === 'assistant' && (
      <Text style={styles.generationTime}>
        {formatDuration(message.generationTimeMs)}
      </Text>
    )}
    {metaExtra}
    {showActions && !isStreaming && (
      <TouchableOpacity
        style={styles.actionHint}
        onPress={onMenuOpen}
        accessibilityRole="button"
        accessibilityLabel="Message actions"
      >
        <Text style={styles.actionHintText}>•••</Text>
      </TouchableOpacity>
    )}
  </View>
);

const ToolCallWithThinking: React.FC<{
  message: Message;
  showThinking: boolean;
  onToggle: () => void;
  styles: any;
  colors: any;
  hideProse?: boolean;
}> = ({ message, showThinking, onToggle, styles, colors, hideProse }) => {
  // Use buildMessageData (the single source that honors message.reasoningContent from the
  // separate reasoning channel AND inline <think> in content) so a tool-call message keeps
  // its pre-tool-call thinking block. Reading only parseThinkingContent(content) missed the
  // reasoningContent case → the first round of thinking vanished when the tool fired (OD14).
  const tc =
    message.content || message.reasoningContent
      ? buildMessageData(message).parsedContent
      : null;
  const hasText = !hideProse && !!tc?.response?.trim();
  // Left-aligned + bubble-width, matching a NORMAL assistant reply — a tool-call reply is an
  // assistant message, so its thinking box + pre-text + tool cards must line up with every other
  // AI message. (Previously used systemInfoContainer — centered, full-bleed — so the pre-tool-call
  // thinking box lost its left alignment and ran full width in both text and voice mode.)
  return (
    <View style={[styles.container, styles.assistantContainer]}>
      <View style={styles.toolCallReplyContent}>
        {!!tc?.thinking && (
          <View style={styles.thinkingBlockWrapper}>
            <ThinkingBlock
              parsedContent={tc}
              showThinking={showThinking}
              onToggle={onToggle}
              styles={styles}
            />
          </View>
        )}
        {hasText && (
          <View testID="tool-call-pre-text" style={styles.toolCallPreText}>
            <MarkdownText>{tc!.response}</MarkdownText>
          </View>
        )}
        <ToolCallMessage message={message} styles={styles} colors={colors} />
      </View>
    </View>
  );
};

const TimelineThinkingBlock: React.FC<{
  text: string;
  styles: ReturnType<typeof createStyles>;
}> = ({ text, styles }) => {
  // Open by default, the same as a plain turn's reasoning and as on Desktop.
  const [expanded, setExpanded] = useState(true);
  return (
    <ThinkingBlock
      parsedContent={{
        thinking: text,
        response: '',
        isThinkingComplete: true,
      }}
      showThinking={expanded}
      onToggle={() => setExpanded(value => !value)}
      styles={styles}
    />
  );
};

const SyncedAssistantTimeline: React.FC<{
  message: Message;
  styles: ReturnType<typeof createStyles>;
  colors: ReturnType<typeof useTheme>['colors'];
}> = ({ message, styles, colors }) => (
  <>
    {message.timeline?.map((entry, index) => {
      if (entry.kind === 'thinking') {
        return (
          <TimelineThinkingBlock
            key={`thinking:${index}`}
            text={entry.text}
            styles={styles}
          />
        );
      }
      return message.toolArtifacts?.[entry.toolIndex] ? (
        <SyncedToolArtifacts
          key={`tool:${entry.toolIndex}`}
          message={message}
          indexes={[entry.toolIndex]}
          styles={styles}
          colors={colors}
        />
      ) : null;
    })}
  </>
);

// The rendered message bubble (attachments + content + tool row + meta). Split out of
// ChatMessage so its per-section conditionals don't inflate ChatMessage's complexity.
interface MessageBubbleProps {
  message: Message;
  supportingContextParsedContent?: ReturnType<
    typeof buildMessageData
  >['parsedContent'];
  styles: ReturnType<typeof createStyles>;
  colors: ReturnType<typeof useTheme>['colors'];
  isUser: boolean;
  isStreaming?: boolean;
  hasAttachments: boolean;
  bubbleStyle: StyleProp<ViewStyle>;
  parsedContent: ReturnType<typeof buildMessageData>['parsedContent'];
  showThinking: boolean;
  showSupportingContext: boolean;
  showActions: boolean;
  showGenerationDetails: boolean;
  hideProse?: boolean;
  metaExtra?: React.ReactNode;
  onImagePress?: (uri: string) => void;
  onCitationPress?: ChatMessageProps['onCitationPress'];
  onToggleThinking: () => void;
  onToggleSupportingContext: () => void;
  onLongPress: () => void;
  onMenuOpen: () => void;
}

/** The note under a reply that did not finish: cut at the token cap, or ended early (a backend fault).
 *  A reply that was all thinking says so, or the person sees "Work done" and no answer (OGAM #253). */
function cutoffNoteFor(meta: Message['generationMeta'], hasAnswer: boolean): string | null {
  if (meta?.truncated && !hasAnswer) return 'Thinking used up the whole reply. Try again with less thinking.';
  if (meta?.truncated) return 'Reply cut off: it reached the longest length set. Retry to continue.';
  if (meta?.endedEarly) return 'Reply stopped early. Retry to continue.';
  return null;
}

const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  supportingContextParsedContent,
  styles,
  colors,
  isUser,
  isStreaming,
  hasAttachments,
  bubbleStyle,
  parsedContent,
  showThinking,
  showSupportingContext,
  showActions,
  showGenerationDetails,
  hideProse,
  metaExtra,
  onImagePress,
  onCitationPress,
  onToggleThinking,
  onToggleSupportingContext,
  onLongPress,
  onMenuOpen,
}) => {
  const savedVideo = useAppStore(state =>
    message.role === 'assistant'
      ? state.generatedVideos.find(video =>
          message.attachments?.some(attachment =>
            attachment.type === 'video' && attachment.id === video.id,
          ),
        )
      : undefined,
  );
  const generationMeta = savedVideo
    ? { ...videoGenerationMeta(savedVideo), ...message.generationMeta }
    : message.generationMeta;
  const timelineHasThinking = Boolean(
    message.timeline?.some(entry => entry.kind === 'thinking'),
  );
  const timelineHasTools = Boolean(
    message.timeline?.some(entry => entry.kind === 'tool'),
  );
  const hasAssistantWork = Boolean(
    !isUser &&
      (message.timeline?.length ||
        message.toolArtifacts?.length ||
        parsedContent.thinking ||
        supportingContextParsedContent?.thinking),
  );
  const answerParsedContent = hasAssistantWork
    ? { ...parsedContent, thinking: '' }
    : parsedContent;
  const isGeneratedVideo = Boolean(
    !isUser &&
      message.turnKind === 'video' &&
      message.attachments?.length &&
      message.attachments.every(attachment => attachment.type === 'video'),
  );
  // A picture this chat made (not one the person attached): Restyle remakes it in another style.
  const isGeneratedImage = isChatGeneratedImage(message);
  const conversationId = useChatStore(state => state.activeConversationId);
  // Video is Pro: Continue / New shot / Make it a story, and film cards, fill this slot.
  const VideoActions = useSlot(SLOTS.messageVideoActions);
  const showVideoActions = Boolean(
    VideoActions && !isUser && !isStreaming && (isGeneratedVideo || message.videoStoryId),
  );
  // With Pro, the slot draws a generated clip as its own card; core's player is the free fallback.
  const hasVisibleAnswer = Boolean(
    hasAttachments || answerParsedContent.response.trim(),
  );
  const showAnswerBubble =
    hasVisibleAnswer ||
    (message.isThinking && !hasAssistantWork) ||
    (isStreaming && !hasAssistantWork);
  // Tools offered, cutoff state, and generation details describe the response above them. Failed
  // attempts can persist request metadata without producing an answer; those are not turns with a
  // footer, and retries must not leave one metadata block per empty attempt.
  const showTurnFooter =
    !hideProse && !isUser && !isStreaming && hasVisibleAnswer;
  const cutoffNote = cutoffNoteFor(message.generationMeta, hasVisibleAnswer);
  const thoughtOnly = !hasVisibleAnswer && Boolean(message.generationMeta?.truncated && parsedContent.thinking);
  const showCutoffNote = !hideProse && !isUser && !isStreaming && (hasVisibleAnswer || thoughtOnly);
  const unsearched = failedSearch(message);
  const routedToolNames = message.generationMeta?.routedToolNames;
  // How the reply was made and the tools it was offered are developer detail: one "Details" in the
  // time row opens both, instead of two rows under every reply (hand test 64).
  const hasTurnDetails = showTurnFooter && showGenerationDetails && Boolean(generationMeta || routedToolNames?.length);
  return (
    <TouchableOpacity
      testID={isUser ? 'user-message' : 'assistant-message'}
      // Not one accessible block: that folded "Message actions" into the message's label, so a
      // screen reader could not reach it as a button (hand test 39). The parts are read in order.
      accessible={false}
      style={[
        styles.container,
        isUser ? styles.userContainer : styles.assistantContainer,
      ]}
      activeOpacity={0.8}
      // The row fills the list's width, so it catches most taps on the list. With the list's
      // keyboardShouldPersistTaps="handled" a tap the row swallows kept the keyboard up; a tap on
      // the message closes it, as a tap on the empty list does. Controls inside take their own taps.
      onPress={() => Keyboard.dismiss()}
      onLongPress={onLongPress}
      delayLongPress={300}
    >
      {hasAssistantWork && (
        <View style={styles.toolCallReplyContent}>
          <Accordion
            key={isStreaming ? 'live' : 'done'}
            // Desktop's words for the work behind a reply (ChatToolRows STATE_LABELS).
            title={
              isStreaming
                ? 'Working'
                : message.turnStatus === 'failed'
                  ? 'Work failed'
                : message.turnStatus === 'cancelled'
                  ? 'Work stopped'
                  : 'Work done'
            }
            defaultOpen={Boolean(isStreaming)}
            variant="plain"
            testID="assistant-work-toggle"
            whenClosed={
              unsearched !== undefined && (
                <SyncedToolArtifacts message={message} indexes={[unsearched]} styles={styles} colors={colors} />
              )
            }
          >
            {!!message.timeline?.length && (
              <SyncedAssistantTimeline
                message={message}
                styles={styles}
                colors={colors}
              />
            )}
            {!!message.toolArtifacts?.length && !timelineHasTools && (
              <SyncedToolArtifacts
                message={message}
                styles={styles}
                colors={colors}
              />
            )}
            {!!parsedContent.thinking &&
              (!timelineHasThinking || parsedContent.thinkingLabel) && (
                <ThinkingBlock
                  parsedContent={parsedContent}
                  showThinking={showThinking}
                  onToggle={onToggleThinking}
                  styles={styles}
                />
              )}
            {!!supportingContextParsedContent?.thinking && (
              <ThinkingBlock
                parsedContent={supportingContextParsedContent}
                showThinking={showSupportingContext}
                onToggle={onToggleSupportingContext}
                styles={styles}
              />
            )}
          </Accordion>
          {isStreaming && !hideProse && !hasVisibleAnswer && (
            <View testID="streaming-thinking-hint" style={styles.streamingThinkingHint}>
              <View testID="thinking-indicator">
                <ThinkingIndicator />
              </View>
            </View>
          )}
        </View>
      )}

      {(!hideProse || hasAttachments) && showAnswerBubble && !(showVideoActions && isGeneratedVideo) && (
        <View
          testID={message.isThinking ? undefined : 'message-bubble'}
          style={
            message.isThinking
              ? undefined
              : isGeneratedVideo
                ? styles.videoMessage
                : bubbleStyle
          }
        >
          {hasAttachments && (
            <MessageAttachments
              attachments={message.attachments!}
              isUser={isUser}
              styles={styles}
              colors={colors}
              onImagePress={onImagePress}
            />
          )}

          {!isGeneratedVideo && (
            <MessageContent
              isUser={isUser}
              isThinking={message.isThinking}
              content={message.content}
              isStreaming={isStreaming}
              parsedContent={answerParsedContent}
              showThinking={showThinking}
              onToggleThinking={onToggleThinking}
              styles={styles}
              documentSources={message.documentSources}
              onCitationPress={onCitationPress}
            />
          )}
        </View>
      )}

      {showVideoActions && VideoActions && <VideoActions message={message} />}
      <ImageRestyle show={isGeneratedImage && !isStreaming} conversationId={conversationId} messageId={message.id} />

      {!message.isThinking && !isStreaming && !hideProse && hasVisibleAnswer && (
        <MessageMetaRow
          message={message}
          styles={styles}
          isStreaming={isStreaming}
          showActions={showActions}
          onMenuOpen={onMenuOpen}
          metaExtra={hasTurnDetails ? (
            <>
              {metaExtra}
              <TurnDetailsToggle messageId={message.id} styles={styles} colors={colors} />
            </>
          ) : metaExtra}
        />
      )}

      {showCutoffNote && cutoffNote && (
        <View testID="message-cutoff-indicator" style={styles.toolStatusRow}>
          <Icon name="alert-triangle" size={12} color={colors.textMuted} />
          <Text style={styles.toolStatusText}>{cutoffNote}</Text>
        </View>
      )}

      {hasTurnDetails && (
        <TurnDetails
          messageId={message.id}
          generationMeta={generationMeta}
          toolNames={routedToolNames}
          styles={styles}
        />
      )}
    </TouchableOpacity>
  );
};

export const ChatMessage: React.FC<ChatMessageProps> = ({
  message,
  supportingContext,
  isStreaming: isStreamingProp,
  onImagePress,
  onCitationPress,
  onCopy,
  onRetry,
  onEdit,
  onSelectVersion,
  onGenerateImage,
  showActions = true,
  canGenerateImage = false,
  canSpeak: canSpeakProp = false,
  onSpeak: onSpeakProp,
  showGenerationDetails = false,
  animateEntry = false,
  hideProse,
  metaExtra,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [ttsCanSpeak, setTtsCanSpeak] = useState(false);
  const isStreaming = Boolean(isStreamingProp || message.isStreaming);
  const [showActionMenu, setShowActionMenu] = useState(false);
  useEffect(() => {
    let current = true;
    setTtsCanSpeak(false);
    if (showActionMenu) {
      Promise.resolve(callHook<boolean | Promise<boolean>>(HOOKS.audioCanSpeak) ?? false)
        .then(canSpeak => { if (current) setTtsCanSpeak(canSpeak); })
        .catch(() => { if (current) setTtsCanSpeak(false); });
    }
    return () => { current = false; };
  }, [showActionMenu]);
  const [isEditing, setIsEditing] = useState(false);
  // Open by default, as on Desktop: opening the turn's Working / Work done row shows the reasoning
  // straight away; the Thinking row still folds it away.
  const [showThinking, setShowThinking] = useState(true);
  const [showSupportingContext, setShowSupportingContext] = useState(false);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  const { displayContent, parsedContent } = buildMessageData(message);
  const supportingContextParsedContent = supportingContext
    ? buildMessageData(supportingContext).parsedContent
    : undefined;
  const isUser = message.role === 'user';
  const hasAttachments = Boolean(message.attachments?.length);
  const isSupportingContext =
    !isStreaming &&
    // Cut off while still thinking is an unfinished reply, not context: it needs the cut-off note.
    !message.generationMeta?.truncated &&
    !hasAttachments &&
    !message.timeline?.length &&
    !message.toolArtifacts?.length &&
    isSupportingChatContext({
      answer: parsedContent.response,
      reasoning: parsedContent.thinking,
      reasoningLabel: parsedContent.thinkingLabel,
    });
  const bubbleStyle = [
    styles.bubble,
    isUser ? styles.userBubble : styles.assistantBubble,
    hasAttachments ? styles.bubbleWithAttachments : undefined,
  ];

  const handleCopy = () => {
    Clipboard.setString(displayContent);
    messageAction('copy');
    triggerHaptic('notificationSuccess');
    onCopy?.(displayContent);
    setShowActionMenu(false);
    setAlertState(showAlert('Copied', 'Message copied to clipboard'));
  };

  // The sheet closes first, then the card is drawn and the share sheet opens over the chat.
  const handleShareCard = () => {
    setShowActionMenu(false);
    setTimeout(() => {
      shareReplyCard(displayContent).catch(() => {
        setAlertState(showAlert('Could not share', 'The card could not be made. Copy still works.'));
      });
    }, 350);
  };

  const handleRetry = () => {
    onRetry?.(message);
    setShowActionMenu(false);
  };

  const handleEdit = () => {
    setShowActionMenu(false);
    setTimeout(() => setIsEditing(true), 350);
  };

  const handleSaveEdit = (text: string) => {
    const trimmed = typedText(text);
    if (trimmed !== (isUser ? message.content : displayContent) && onEdit) {
      messageAction('edit');
      onEdit(message, trimmed);
    }
    setIsEditing(false);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
  };

  const handleLongPress = () => {
    if (!showActions || isStreaming) return;
    triggerHaptic('impactMedium');
    setShowActionMenu(true);
  };

  const handleGenerateImage = () => {
    const source = isUser ? message.content : parsedContent.response;
    onGenerateImage?.(source.trim().slice(0, 500));
    setShowActionMenu(false);
  };

  const canSpeak = !isUser && !isStreaming && (canSpeakProp || ttsCanSpeak);

  const handleSpeak = () => {
    setShowActionMenu(false);
    if (onSpeakProp) {
      onSpeakProp();
      return;
    }
    callHook(HOOKS.audioSpeak, displayContent, message.id);
  };

  if (message.isSystemInfo) {
    return (
      <SystemInfoMessage
        content={displayContent}
        styles={styles}
        alertState={alertState}
        onCloseAlert={() => setAlertState(hideAlert())}
      />
    );
  }
  if (message.role === 'tool')
    return (
      <ToolResultMessage message={message} styles={styles} colors={colors} />
    );
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return (
      <ToolCallWithThinking
        message={message}
        showThinking={showThinking}
        onToggle={() => setShowThinking(!showThinking)}
        styles={styles}
        colors={colors}
        hideProse={hideProse}
      />
    );
  }
  if (isSupportingContext) {
    const supportingContextView = (
      <View
        testID="assistant-message"
        style={[styles.container, styles.assistantContainer]}
      >
        <View style={styles.toolCallReplyContent}>
          <Accordion
            title={
              message.turnStatus === 'cancelled'
                ? 'Work stopped'
                : message.turnStatus === 'failed'
                  ? 'Work failed'
                  : 'Work done'
            }
            variant="plain"
            testID="assistant-work-toggle"
          >
            <ThinkingBlock
              parsedContent={parsedContent}
              showThinking={showThinking}
              onToggle={() => setShowThinking(!showThinking)}
              styles={styles}
            />
          </Accordion>
        </View>
      </View>
    );
    return (
      <AnimatedEntry index={0} play={animateEntry}>{supportingContextView}</AnimatedEntry>
    );
  }
  const messageBody = (
    <MessageBubble
      message={message}
      supportingContextParsedContent={supportingContextParsedContent}
      styles={styles}
      colors={colors}
      isUser={isUser}
      isStreaming={isStreaming}
      hasAttachments={hasAttachments}
      bubbleStyle={bubbleStyle}
      parsedContent={parsedContent}
      showThinking={showThinking}
      showSupportingContext={showSupportingContext}
      showActions={showActions}
      showGenerationDetails={showGenerationDetails}
      hideProse={hideProse}
      metaExtra={metaExtra}
      onImagePress={onImagePress}
      onCitationPress={onCitationPress}
      onToggleThinking={() => setShowThinking(!showThinking)}
      onToggleSupportingContext={() =>
        setShowSupportingContext(!showSupportingContext)
      }
      onLongPress={handleLongPress}
      onMenuOpen={() => setShowActionMenu(true)}
    />
  );

  return (
    <>
      {/* Always wrapped: adding the wrapper later rebuilt the row and closed what someone had opened in it. */}
      <AnimatedEntry index={0} play={animateEntry}>{messageBody}</AnimatedEntry>
      {onSelectVersion && !isStreaming ? (
        <VersionSwitcher
          message={message}
          onSelect={direction => onSelectVersion(message, direction)}
        />
      ) : null}

      <MessageOverlays
        message={message}
        styles={styles}
        colors={colors}
        showActionMenu={showActionMenu}
        isEditing={isEditing}
        isUser={isUser}
        canEdit={!!onEdit}
        canRetry={!!onRetry}
        canGenerateImage={canGenerateImage && !!onGenerateImage}
        canSpeak={canSpeak}
        displayContent={displayContent}
        alertState={alertState}
        onCloseActionMenu={() => setShowActionMenu(false)}
        onCopy={handleCopy}
        onShareCard={displayContent.trim() ? handleShareCard : undefined}
        onEdit={handleEdit}
        onRetry={handleRetry}
        onGenerateImage={handleGenerateImage}
        onSpeak={handleSpeak}
        onSaveEdit={handleSaveEdit}
        onCancelEdit={handleCancelEdit}
        onCloseAlert={() => setAlertState(hideAlert())}
      />
    </>
  );
};
