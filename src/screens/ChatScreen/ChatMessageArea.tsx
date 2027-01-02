import type { StepUp } from './useStepUp';
import { useTextModelReadiness } from '../../hooks/useTextModelReadiness';
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  View,
  FlatList,
  Text,
  Platform,
} from 'react-native';
import { LIST_CLIPPING_PROPS } from '../../constants/listClipping';
import { useUiModeStore } from '../../stores/uiModeStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardVisible } from '../../hooks/useKeyboardVisible';
import Icon from 'react-native-vector-icons/Feather';
import Animated, { FadeIn } from 'react-native-reanimated';
import {
  ChatInput,
  ThinkingIndicator,
  ModelFailureCard,
  MtpAdviceCard,
  SmarterModelCard,
  RequiredThinkingAdviceCard,
  VisionRepairAdviceCard,
} from '../../components';
import { AnimatedPressable } from '../../components/AnimatedPressable';
import { generationService } from '../../services';
import type { QueueActions } from '../../components/ChatInput/Toolbar';
import { RestyleSheet } from '../../components/MediaStyles/RestyleSheet';
import { EmptyChat, starterMode } from './ChatScreenComponents';
import { retryArrivingChatModel } from '../../services/arrivingChatModel';
import type { ImageModeState, Message } from '../../types';
import { chatRowKey } from './types';
import { getPlaceholderText, useChatScreen } from './useChatScreen';
import { createStyles } from './styles';
import { useTheme } from '../../theme';
import { SetupAskCards } from '../../components/SetupAskCards';
import { useAppStore } from '../../stores';
import { getToolExtensions } from '../../services/tools/extensions';
import { enableAssistantTools, useAssistantToolAvailability, useExtensionToolCount } from '../../services/tools/useExtensionToolCount';
import { offeredTools } from '../../services/tools';
import { useOpenProTools } from '../../hooks/useOpenProTools';
import { useIsProActive } from '../../hooks/useIsProActive';
import { getSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../navigation/types';
import { SPACING } from '../../constants';
import { proGateShown } from '../../services/analytics/analytics';
import { toolsForTurn, useHasSearchableKnowledge } from '../../services/documents/searchableKnowledge';
import { scrollToContentEnd } from './scrollToContentEnd';
import { useMediaLanding } from './useMediaLanding';
import { useGetPro } from '../../hooks/useGetPro';
import { useOtherProduct } from '../../hooks/useOtherProduct';

export type ChatMessageAreaProps = {
  assistantSelected: boolean;
  onAssistantSelectedChange: (selected: boolean) => void;
  flatListRef: React.RefObject<FlatList | null>;
  isNearBottomRef: React.MutableRefObject<boolean>;
  /** A screen reader is on: the list does not move by itself, or it takes the reader's place with it. */
  screenReaderOn: boolean;
  chat: ReturnType<typeof useChatScreen>;
  styles: ReturnType<typeof createStyles>;
  colors: ReturnType<typeof useTheme>['colors'];
  handleScroll: (event: any) => void;
  renderItem: (info: { item: any; index: number }) => React.JSX.Element;
  /** The offer of a smarter model, or null when this chat has none to make. */
  stepUp: StepUp | null;
  onPhotoAttached: (attached: boolean) => void;
};

// The bottom gap below the input controls should visually MATCH the top gap
// (the ChatInput container's paddingTop = 12), not consume the full home-indicator
// safe-area inset — that made the bottom feel like a large dead band vs the top.
// The container already pads its bottom by 8, so cap the extra footer at 4 → 12
// total, symmetric with the top. Collapses to 0 while the keyboard is up.
//
// BUT that cap only applies to a thin overlay inset (iOS home indicator / gesture
// nav), which draws *over* content. A 3-button navigation bar is opaque and owns
// real space at the bottom — capping there renders the input controls UNDER the
// nav buttons. We distinguish by the inset size (not Platform.OS): anything above
// the overlay threshold is a real nav bar, so honor the full inset and clear it.
const FOOTER_SAFE_CAP = 4;
const IOS_COMPOSER_LIFT = SPACING.sm;
// Home-indicator / gesture-nav overlays sit at ~24px or below on the devices we
// target; a 3-button nav bar is taller. Above this, treat the inset as opaque.
const OVERLAY_INSET_MAX = 24;
// Voice mode's round mic is the whole screen's control: a tap low on it must never
// land on the home bar, which takes the swipe instead.
const VOICE_HOME_BAR_CLEARANCE = 24;
// The mic grows by this much while it listens.
const VOICE_MIC_GROWTH = SPACING.sm;
export const computeFooterPaddingBottom = (
  keyboardVisible: boolean,
  insetBottom: number,
  voiceMode = false,
): number => {
  if (keyboardVisible) return 0;
  if (voiceMode && insetBottom > 0 && insetBottom <= OVERLAY_INSET_MAX) return insetBottom + VOICE_MIC_GROWTH;
  if (voiceMode && Platform.OS === 'ios' && insetBottom > 0) return VOICE_HOME_BAR_CLEARANCE + VOICE_MIC_GROWTH;
  if (Platform.OS === 'ios') return IOS_COMPOSER_LIFT + Math.min(insetBottom, FOOTER_SAFE_CAP);
  // Opaque nav bar (tall inset): pad the full inset so controls clear it.
  if (insetBottom > OVERLAY_INSET_MAX) return insetBottom;
  // Thin overlay inset: keep the symmetric-with-top cap.
  return Math.min(insetBottom, FOOTER_SAFE_CAP);
};

// Show the "tap to continue" bar only when a text reply is genuinely PENDING — the
// selected text model was evicted AND the last message is an unanswered user turn.
// After a completed turn (text or image), the last message is an assistant reply, so
// the bar hides — it read as misplaced when it lingered after a finished image turn.
// Checking the tail role is modality-agnostic: any completed turn ends with 'assistant'.
export const shouldShowEvictedBar = (
  chat: ReturnType<typeof useChatScreen>,
): boolean => {
  if (!chat.textModelEvicted || chat.isModelLoading || chat.isCompacting)
    return false;
  if (chat.isGeneratingImage) return false;
  if (!chat.activeModelId || chat.activeModelInfo?.isRemote) return false;
  const last = chat.displayMessages[chat.displayMessages.length - 1];
  return last?.role === 'user';
};

// "Model unloaded to free memory — tap to continue": the active text model was evicted
// (e.g. an image/TTS load in voice mode) but stays selected. Tapping reloads it.
const ModelEvictedBar: React.FC<{
  visible: boolean;
  onPress: () => void;
  styles: any;
  colors: any;
}> = ({ visible, onPress, styles, colors }) => {
  if (!visible) return null;
  return (
    <Animated.View entering={FadeIn.duration(200)}>
      <AnimatedPressable style={styles.pendingSettingsBar} onPress={onPress}>
        <Icon name="cpu" size={16} color={colors.warning} />
        <Text style={styles.pendingSettingsText}>
          Model unloaded to free memory — tap to continue
        </Text>
        <Icon name="refresh-cw" size={14} color={colors.warning} />
      </AnimatedPressable>
    </Animated.View>
  );
};

// Small status bar above the input: classifying takes precedence over the
// background model-load indicator.
const ModelStatusBar: React.FC<{
  loading: boolean;
  classifying: boolean;
  modelName?: string;
  styles: any;
}> = ({ loading, classifying, modelName, styles }) => {
  // The app's OWN "working" indicator, not the platform ActivityIndicator. On Android that renders a
  // Material arc whose tapered end reads as a static rotate glyph — the bar looked like it was
  // offering a retry button rather than telling you a model was loading (device-confirmed). The
  // pulsing dots are the same thing the reply bubble uses while the model works, so "working" looks
  // the same everywhere and can never be mistaken for something to press.
  if (classifying) {
    return (
      <View style={styles.classifyingBar}>
        <ThinkingIndicator
          text="Understanding your request..."
          textStyle={styles.classifyingText}
        />
      </View>
    );
  }
  if (loading) {
    return (
      <View style={styles.classifyingBar}>
        <ThinkingIndicator
          text={modelName ? `Loading ${modelName}...` : 'Loading model...'}
          textStyle={styles.classifyingText}
        />
      </View>
    );
  }
  return null;
};

/**
 * Compacting can take a minute on a phone (the model summarises the older turns). Say what it is for
 * and how long it has run, so the wait never looks stuck (hand test 23: 90 s of bare dots).
 */
const CompactingNote: React.FC = () => {
  const [seconds, setSeconds] = React.useState(0);
  React.useEffect(() => {
    const timer = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ThinkingIndicator
      text={`Making room for your answer by summarising earlier messages${seconds >= 5 ? ` · ${seconds} s` : '…'}`}
    />
  );
};

/**
 * How many rows an opening chat renders first, counted back from its newest message. The list
 * renders further rows on a timer batch, and on a cold start the JS timers waited 6 to 22 s while
 * Sync ran (device log, hand test 58), so rows the first render leaves out can stay missing that
 * long. Starting the first render at the newest rows puts the newest message on screen with no timer.
 */
const OPENING_ROWS = 15;
const ignoreScrollToIndexFailure = () => undefined;

/** The chat list's position rule: keep the first visible row in place; never auto-scroll to the start. */
const CHAT_LIST_KEEP_POSITION = { minIndexForVisible: 0 } as const;


/**
 * The smarter model's card. Its warning about a photo sits above the message box, beside that photo. Every other offer
 * sits in the chat under the reply, and scrolls with it, so it never pushes an answer off the screen.
 */
const StepUpCard: React.FC<{ place: 'photo' | 'reply'; stepUp: StepUp | null | undefined; onUseComputer: () => void }> = ({ place, stepUp, onUseComputer }) => {
  if (!stepUp?.reason || (stepUp.reason === 'photo') !== (place === 'photo')) return null;
  const { smarter, reason, onSwitch, onClose } = stepUp;
  return <SmarterModelCard smarter={smarter} reason={reason} onSwitch={onSwitch} onClose={onClose} onUseComputer={onUseComputer} />;
};

export const ChatMessageArea: React.FC<ChatMessageAreaProps> = ({
  assistantSelected,
  onAssistantSelectedChange,
  flatListRef,
  isNearBottomRef,
  screenReaderOn,
  chat,
  styles,
  colors,
  handleScroll,
  renderItem,
  stepUp,
  onPhotoAttached,
}) => {
  const hasScrolledRef = React.useRef(false);
  // What the composer is making: an empty chat suggests pictures or clips to match.
  const [composerMode, setComposerMode] = useState<ImageModeState>('auto');
  // A chat opens at its newest message. The list renders in batches, so one scroll on the first
  // layout lands at the end of the first batch only; until you touch the list, every growth pins
  // it to the end again (hand test 51: a long chat opened from Home sat at its oldest message).
  const openingRef = React.useRef(true);
  // While a chat opens, rows above the end are still measuring. Keeping the first visible row in
  // place (maintainVisibleContentPosition) then pushes the end out of view, so it is switched on
  // only once the content has stopped growing (hand test 53: a cold open sat two turns short).
  const [settled, setSettled] = useState(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    openingRef.current = true;
    hasScrolledRef.current = false;
    setSettled(false);
    // Never hidden for long: whatever the content does, the list shows within 800 ms.
    const fallback = setTimeout(() => setSettled(true), 800);
    return () => {
      clearTimeout(fallback);
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, [chat.activeConversationId]);
  const interfaceMode = useUiModeStore(s => s.interfaceMode);
  // Voice mode draws a live reply and a finished one as different players, so each keeps its own row.
  const rowKey = useCallback(
    (item: Message, index: number) =>
      interfaceMode === 'audio' ? item.id : chatRowKey(chat.displayMessages, item, index),
    [chat.displayMessages, interfaceMode],
  );
  const tabNav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  // Download the desktop app, or open the computer already paired (the shared rule).
  const desktopApp = useOtherProduct('smarter-model')('desktop');
  // The chat cannot answer: no model, or the computer it ran on is asleep. Said above the field.
  const textReadiness = useTextModelReadiness();
  const composerDisabled = !chat.hasActiveModel && !chat.arrivingTextModel;
  const showTextReadiness =
    !textReadiness.readiness.ready && (composerDisabled || textReadiness.offline);
  const getPro = useGetPro();
  const toolCountHintDismissed = useAppStore(state => state.toolCountHintDismissed);
  // Subscribe to Pro activation so this re-renders the moment a license is
  // activated. loadProFeatures() registers the tool extensions + the Pro Tools
  // screen in one pass; without this subscription the getToolExtensions() reads
  // below are non-reactive and the Pro Tools badge stayed stale until an app
  // restart. Return is intentionally unused — the count is naturally 0 when Pro
  // is inactive (no extensions registered); we only need the re-render.
  const isProActive = useIsProActive();
  const queueActions: QueueActions = {
    onSendNow: id => {
      chat.handleSendQueuedNow(id);
    },
    onRemove: id => generationService.removeFromQueue(id),
    onResume: () => generationService.resumeQueue(),
    onClear: () => generationService.clearQueue(),
    onRetryModel: () => {
      if (chat.arrivingTextModel) retryArrivingChatModel(chat.arrivingTextModel).catch(() => undefined);
    },
    onPickModel: () => chat.setShowModelSelector(true),
  };
  const assistantAvailability = useAssistantToolAvailability();
  // extToolCount is the live MCP tool count (the email/calendar extension reports 0
  // here because those live in settings.enabledTools — see EmailCalendarExtension).
  // Subscribed, not read at render: deactivating an MCP server cleared the store but the mounted
  // chat never re-rendered, so the badge said 3 while the Pro tools screen said none.
  const extToolCount = useExtensionToolCount();
  // Pro tools (email/calendar) are toggled through settings.enabledTools, so count
  // how many of them are on and fold MCP in — this is the "Pro Tools" badge.
  const searchableKnowledge = useHasSearchableKnowledge(chat.activeConversation);
  const proToolIds = getToolExtensions().flatMap(e =>
    (e.getToolDefinitions?.() ?? []).map(tool => tool.id),
  );
  const proToolsActiveCount = proToolIds.filter(id =>
    chat.enabledTools.includes(id),
  ).length;
  const proToolsCount = proToolsActiveCount + extToolCount;
  // The free Tools page lists only the tools offered now, so its badge counts just those
  // (pro email/calendar ids are surfaced under Pro Tools instead, not double-counted; the video
  // tool counts only while Pro video is on).
  const freeToolIds = new Set(offeredTools().map(tool => tool.id));
  // The same rule the turn sends by: knowledge search counts only when there is something to search.
  const freeToolsCount = toolsForTurn(chat.enabledTools, searchableKnowledge).filter(id =>
    freeToolIds.has(id),
  ).length;
  const totalToolCount = freeToolsCount + proToolsCount;
  const handleProToolsPress = useOpenProTools();
  const showSettingsDot = totalToolCount > 3 && !toolCountHintDismissed;
  const [inputHeight, setInputHeight] = useState(84);
  const flatListHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  // Where the list ends, from the latest layout: the scroll does not wait for the native mount.
  const contentExtent = () => ({ contentHeight: contentHeightRef.current, listHeight: flatListHeightRef.current });
  const generationWasActiveRef = useRef(false);
  const userScrolledDuringGenerationRef = useRef(false);

  // Your own message comes into view the moment you send it: a sent message is the one thing you
  // always want to see, whatever the list was doing (hand test 50: out of view ~5 s, keyboard up).
  // Keyed on the newest USER message, not the last row: a thinking row lands in the same render as
  // the sent message, so the sent one is never last (hygiene found this; the scroll never ran).
  const lastSentId = useMemo(() => {
    for (let i = chat.displayMessages.length - 1; i >= 0; i -= 1) {
      if (chat.displayMessages[i].role === 'user') return chat.displayMessages[i].id;
    }
    return undefined;
  }, [chat.displayMessages]);
  useEffect(() => {
    if (!lastSentId) return;
    userScrolledDuringGenerationRef.current = false;
    requestAnimationFrame(() => scrollToContentEnd(flatListRef.current, true));
  }, [lastSentId, flatListRef]);

  const mediaRow = useMediaLanding({
    listRef: flatListRef,
    listHeight: () => flatListHeightRef.current,
    rows: chat.displayMessages,
    settled,
    following: () => !screenReaderOn && (openingRef.current || isNearBottomRef.current || !userScrolledDuringGenerationRef.current),
    onLand: () => { openingRef.current = false; },
  });

  // Bottom safe-area for the input footer. We own it here (rather than on the
  // screen's SafeAreaView) so the inset replaces — not stacks on top of — the
  // input's own bottom padding, and collapses while the keyboard is open (the
  // keyboard already covers the home-indicator / gesture area). Using the live
  // inset value keeps this correct on both iOS and Android without any
  // Platform.OS layout branching.
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const footerPaddingBottom = computeFooterPaddingBottom(
    keyboardVisible,
    insets.bottom,
    interfaceMode === 'audio',
  );
  const isStreaming = chat.isStreaming || chat.isThinking;
  const prevIsStreamingRef = useRef(isStreaming);
  useEffect(() => {
    prevIsStreamingRef.current = isStreaming;
  }, [isStreaming]);
  useEffect(() => {
    if (
      chat.isGeneratingForThisConversation &&
      !generationWasActiveRef.current
    ) {
      userScrolledDuringGenerationRef.current = false;
    }
    generationWasActiveRef.current = chat.isGeneratingForThisConversation;
  }, [chat.isGeneratingForThisConversation]);
  const activeModelRepoId = chat.activeModelId
    ?.split('/')
    .slice(0, 2)
    .join('/');
  const handleRepairVision = activeModelRepoId
    ? () => tabNav.navigate('DownloadManager')
    : undefined;
  const scrollToBottomStyle = useMemo(
    () => [styles.scrollToBottomContainer, { bottom: inputHeight + 8 }],
    [styles.scrollToBottomContainer, inputHeight],
  );
  return (
    <>
      {chat.displayMessages.length === 0 ? (
        // Voice mode gets its own welcome hero (big "tap to speak" mic); free
        // builds / chat mode fall back to the standard empty chat.
        (() => {
          const AudioEmpty = getSlot(SLOTS.chatEmptyAudio);
          return AudioEmpty && interfaceMode === 'audio' ? (
            <AudioEmpty />
          ) : (
            <EmptyChat
              styles={styles}
              colors={colors}
              activeModel={chat.activeModel}
              activeModelName={chat.activeModelName}
              activeProject={chat.activeProject}
              setShowProjectSelector={chat.setShowProjectSelector}
              isRemote={chat.activeModelInfo?.leavesPhone}
              arriving={chat.arrivingTextModel}
              quickStarter={stepUp?.smarter.current.level === 'quick'}
              onRetryArriving={queueActions.onRetryModel}
              mode={starterMode(composerMode)}
              // Text starters need a text model: with only an image model a tap drew a picture. Picture and clip
              // starters show only once the composer turned that mode on, which checked its model.
              onStarter={
                composerMode === 'force' || composerMode === 'video'
                  ? prompt => chat.handleSend(prompt, undefined, composerMode)
                  : (chat.hasTextModel || chat.arrivingTextModel) && !chat.isModelLoading
                    ? prompt => chat.handleSend(prompt)
                    : undefined
              }
            />
          );
        })()
      ) : (
        <FlatList
          testID="chat-message-list"
          // Each chat opens in a new list, so its first render starts at its newest rows.
          key={chat.activeConversationId ?? 'new-chat'}
          ref={flatListRef}
          data={chat.displayMessages}
          initialNumToRender={OPENING_ROWS}
          initialScrollIndex={Math.max(0, chat.displayMessages.length - OPENING_ROWS)}
          // The rows are not measured yet, so the list cannot scroll to that index itself; the
          // content-size pin below brings it to the end instead.
          onScrollToIndexFailed={ignoreScrollToIndexFailure}
          renderItem={({ item, index }) => mediaRow(item, index, renderItem({ item, index }))}
          keyExtractor={rowKey}
          extraData={interfaceMode}
          ListFooterComponent={<><SetupAskCards /><StepUpCard place="reply" stepUp={stepUp} onUseComputer={desktopApp.onPress} /></>}
          contentContainerStyle={styles.messageList}
          onScroll={handleScroll}
          onContentSizeChange={(_w, h) => {
            contentHeightRef.current = h;
            // Every pin goes to the end this layout reports. This first change arrives before any row
            // has reported its height, so FlatList.scrollToEnd would scroll to 0, the oldest message,
            // and on a cold start the timers that pin again wait for seconds (hand test 58).
            if (openingRef.current && h > 0) {
              scrollToContentEnd(flatListRef.current, false, contentExtent());
              // Settled once the content has not grown for 400 ms: one last scroll, then the list
              // keeps a reader's place as usual.
              if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
              settleTimerRef.current = setTimeout(() => {
                if (openingRef.current) scrollToContentEnd(flatListRef.current, false, contentExtent());
                // A screen reader moves through the list without a drag, so the drag below never ends the opening.
                if (screenReaderOn) openingRef.current = false;
                setSettled(true);
              }, 400);
              hasScrolledRef.current = true;
            } else if (!hasScrolledRef.current && h > 0) {
              // Initial layout: force scroll to bottom regardless of isNearBottom
              scrollToContentEnd(flatListRef.current, false, contentExtent());
              hasScrolledRef.current = true;
            } else if (
              !screenReaderOn &&
              (isNearBottomRef.current ||
                (chat.isGeneratingForThisConversation &&
                  !userScrolledDuringGenerationRef.current))
            ) {
              scrollToContentEnd(flatListRef.current, false, contentExtent());
            }
          }}
          onScrollBeginDrag={() => {
            openingRef.current = false;
            if (chat.isGeneratingForThisConversation) {
              userScrolledDuringGenerationRef.current = true;
            }
          }}
          onLayout={e => {
            const newHeight = e.nativeEvent.layout.height;
            const prevHeight = flatListHeightRef.current;
            flatListHeightRef.current = newHeight;
            // An opening chat stays at its end when the list changes height (a bar appears above the
            // composer), at once: on a cold start the timer below waited seconds (device, iPhone).
            if (openingRef.current && contentHeightRef.current > 0) {
              scrollToContentEnd(flatListRef.current, false, contentExtent());
            } else if (!screenReaderOn && prevHeight > 0 && newHeight < prevHeight) {
              setTimeout(
                () => scrollToContentEnd(flatListRef.current, true),
                50,
              );
            }
          }}
          scrollEventThrottle={16}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // Keep the reader's place when rows above them change, and nothing more. No
          // autoscrollToTopThreshold: that option is for inverted lists, where the top is the
          // newest message. In this list the top is the OLDEST message, so whenever the offset sat
          // within 100 pt of the start (a short chat, or any chat once the keyboard shrinks the
          // list) iOS jumped to the first message on each content change, against scrollToEnd,
          // and a streaming reply stayed out of view (hand test, iPhone, keyboard up).
          maintainVisibleContentPosition={settled && !screenReaderOn ? CHAT_LIST_KEEP_POSITION : undefined}
          {...LIST_CLIPPING_PROPS}
        />
      )}
      {chat.showScrollToBottom && chat.displayMessages.length > 0 && (
        <Animated.View
          entering={FadeIn.duration(150)}
          style={scrollToBottomStyle}
        >
          <AnimatedPressable
            hapticType="impactLight"
            style={styles.scrollToBottomButton}
            accessibilityRole="button"
            accessibilityLabel="Go to the newest message"
            onPress={() => scrollToContentEnd(flatListRef.current, true)}
          >
            <Icon name="chevron-down" size={20} color={colors.textSecondary} />
          </AnimatedPressable>
        </Animated.View>
      )}
      <ModelStatusBar
        // While generating for this chat the loading state is shown inside the
        // reply bubble ("Loading <model>…"), so don't also show it in this bar.
        loading={chat.isModelLoading && !chat.isGeneratingForThisConversation}
        classifying={chat.isClassifying}
        modelName={chat.loadingModel?.name}
        styles={styles}
      />
      {chat.isCompacting && (
        <Animated.View
          entering={FadeIn.duration(200)}
          style={styles.classifyingBar}
        >
          <CompactingNote />
        </Animated.View>
      )}
      {/* Everything between the list and the composer is one stack, ordered by SHAPE, not by
          when it was added: rounded cards first, then the flat full-bleed bars directly above
          the composer. A flat bar carries a top border edge-to-edge, so putting one above a
          rounded card draws a hard rule across the card's top corners and the card reads as
          clipped. Cards on top, bars at the bottom, and each group keeps its own order. */}
      {/* Every model failure but a picture's or a clip's: those, and everything about one being made, are in
          the media sheet the header opens, so nothing about them stacks up here. */}
      <ModelFailureCard conversationId={chat.activeConversationId} />
      <StepUpCard place="photo" stepUp={stepUp} onUseComputer={desktopApp.onPress} />
      {/* Reload through the SAME seam the reload banner uses — one owner of "reload the text model". */}
      <MtpAdviceCard onEnable={chat.handleReloadTextModel} />
      <RequiredThinkingAdviceCard
        modelName={chat.activeModelName}
        required={Boolean(
          chat.activeRemoteModel?.capabilities.thinkingLevelsOnly,
        )}
      />
      {/* A vision model missing its projector: repairable from here, because this is where the
          user finds out they cannot attach a photo. */}
      <VisionRepairAdviceCard onRepaired={chat.handleReloadTextModel} />
      {chat.hasPendingSettings &&
        !chat.isCompacting &&
        !chat.activeModelInfo?.isRemote && (
          <Animated.View entering={FadeIn.duration(200)}>
            <AnimatedPressable
              testID="reload-model-banner"
              style={styles.pendingSettingsBar}
              onPress={chat.handleReloadTextModel}
            >
              <Icon name="alert-circle" size={16} color={colors.warning} />
              <Text style={styles.pendingSettingsText}>
                Settings changed — tap to reload model
              </Text>
              <Icon name="refresh-cw" size={14} color={colors.warning} />
            </AnimatedPressable>
          </Animated.View>
        )}
      {/* Text model evicted to free RAM (e.g. voice-mode image/TTS load) but still
          selected — reload it on demand, even a large model. This flat "tap to continue"
          snackbar sits directly above the composer, BELOW the rounded cards. */}
      <ModelEvictedBar
        visible={shouldShowEvictedBar(chat)}
        onPress={chat.handleReloadTextModel}
        styles={styles}
        colors={colors}
      />
      <View onLayout={e => setInputHeight(e.nativeEvent.layout.height)}>
        <RestyleSheet
          onSend={(prompt, kind) => chat.handleSend(prompt, undefined, kind === 'video' ? 'video' : 'force')}
        />
        <ChatInput
          startMode={chat.startMode}
          onImageModeChange={setComposerMode}
          onPhotoAttached={onPhotoAttached}
          assistantSelected={assistantSelected}
          onAssistantSelectedChange={onAssistantSelectedChange}
          onSend={chat.handleSend}
          onStop={chat.handleStop}
          disabled={!chat.hasActiveModel && !chat.arrivingTextModel}
          isGenerating={chat.isBusyHere}
          supportsVision={chat.supportsVision}
          visionNeedsRepair={chat.visionNeedsRepair}
          conversationId={chat.activeConversationId}
          bottomInset={footerPaddingBottom}
          imageModelLoaded={chat.imageModelLoaded}
          onOpenSettings={() => chat.setShowSettingsPanel(true)}
          queue={chat.queue}
          queueActions={queueActions}
          placeholder={getPlaceholderText({
            hasModel: chat.hasActiveModel || !!chat.arrivingTextModel,
            isModelLoading: chat.isModelLoading,
            supportsVision: chat.supportsVision,
            imageOnly: chat.imageModelLoaded && !chat.hasTextModel,
          })}
          onToolsPress={() => tabNav.navigate('Tools')}
          enabledToolCount={freeToolsCount}
          showSettingsDot={showSettingsDot}
          mcpToolCount={proToolsCount}
          onMcpPress={handleProToolsPress}
          supportsToolCalling={chat.supportsToolCalling}
          supportsThinking={chat.supportsThinking}
          onRepairVision={handleRepairVision}
          isRemote={chat.activeModelInfo.isRemote}
          onImagePress={chat.handleImagePress}
          assistantAvailability={
            !isProActive
              ? 'no-pro'
              : assistantAvailability
          }
          onAssistantEnableTools={enableAssistantTools}
          onAssistantUpgrade={() => {
            proGateShown('assistant');
            getPro('chat-assistant');
          }}
          onAssistantSetupSync={() => tabNav.navigate('Sync')}
          readiness={showTextReadiness ? textReadiness.readiness : undefined}
          onReadinessRetry={textReadiness.retry}
          onChooseModel={() => chat.setShowModelSelector(true)}
          onFindComputer={() => tabNav.navigate('RemoteServers')}
          onGetVideoModel={() => tabNav.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'video' } })}
          onVideoUpgrade={() => {
            proGateShown('video');
            getPro('chat-video');
          }}
        />
      </View>
    </>
  );
};
