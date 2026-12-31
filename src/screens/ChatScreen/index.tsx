import { videoModelDisplayName } from '../../utils/modelHelpers';
import { useAppStore } from '../../stores/appStore';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Platform } from 'react-native';
// Edge-to-edge-aware KeyboardAvoidingView. RN's own version leaves a residual
// padding band on Android under edge-to-edge (adjustResize is a no-op there);
// this one reconciles the keyboard frame against the navigation-bar inset.
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useScreenReaderEnabled } from '../../hooks/useScreenReaderEnabled';
import { scrollToContentEnd } from './scrollToContentEnd';
import { useUiModeStore } from '../../stores/uiModeStore';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../navigation/types';
import {
  CustomAlert,
  hideAlert,
  showAlert,
  SharePromptSheet,
  ProAhaSheet,
} from '../../components';
import { useEjectAllModels } from '../../hooks/useEjectAllModels';
import {
  subscribeSharePrompt,
  type ShareVariant,
} from '../../utils/sharePrompt';
import { subscribeProPrompt } from '../../services/proPrompt';
import { voiceSession } from '../../services/voiceSession';
import type { Message } from '../../types';
import { useTheme, useThemedStyles } from '../../theme';
import { createStyles } from './styles';
import { useChatScreen } from './useChatScreen';
import { useStepUp } from './useStepUp';
import { MessageRenderer } from './MessageRenderer';
import { unansweredQuestionId } from '../../utils/unansweredQuestion';
import { NoModelScreen, ChatHeader } from './ChatScreenComponents';
import {
  openDocumentPage,
  useChatDocumentsSheet,
} from '../../components/ChatDocumentsSheet';
import { ChatModalSection } from './ChatModalSection';
import { ChatMessageArea } from './ChatMessageArea';
import {
  ModelsManagerSheet,
  ModelRowType,
  type ModelRowLabels,
} from '../../components/models/ModelsManagerSheet';
import { useSearchModelLabel } from '../../hooks/useSearchModelLabel';
import { WhisperPickerSheet } from '../../components/models/WhisperPickerSheet';
import { VoiceModelsSheet } from '../../components/models/VoiceModelsSheet';
import { useWhisperStore } from '../../stores/whisperStore';
import { WHISPER_MODELS } from '../../services';
import { transcriptionModelName } from '../../services/whisperModels';
import { useWithRemoteCatalog } from '../../stores/modelCatalogStore';
import { useActiveRemoteModelLabels } from '../../hooks/useActiveRemoteModelLabels';
import { useChatStore } from '../../stores';
import { isMediaFailure, useModelFailureStore } from '../../stores/modelFailureStore';
import { useNextMessageStore } from '../../stores/nextMessageStore';
import { useIsFocused } from '@react-navigation/native';
import { MediaJobsButton } from '../../components/MediaJobs/MediaJobsButton';
import { LivingField } from '../../components/LivingField';
import { useGetPro } from '../../hooks/useGetPro';

/** In Voice mode, with the mic open or a reply being made or spoken. */
const isTalking = (): boolean =>
  useUiModeStore.getState().interfaceMode === 'audio' &&
  ['listen', 'speak'].includes(voiceSession.current().state);

function countConversationImages(messages: Message[] | undefined): number {
  return (messages || []).reduce(
    (n: number, m: Message) =>
      n + (m.attachments?.filter(a => a.type === 'image').length || 0),
    0,
  );
}
export const ChatScreen: React.FC = () => {
  const flatListRef = React.useRef<FlatList>(null);
  const isNearBottomRef = React.useRef(true);
  // Moving the list moves a screen reader's place in it, so with one on the list never scrolls by itself.
  const screenReaderOn = useScreenReaderEnabled();
  const rootNavigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const getPro = useGetPro();
  const styles = useThemedStyles(createStyles);
  const isFocused = useIsFocused();
  const chat = useChatScreen();
  const { stepUp, onPhotoAttached, trySmarterId, onTrySmarter } = useStepUp(chat, message => chat.handleRetryMessage(message, false));
  // Counted once per change to the chat, not on every render: opening a sheet re-renders this screen.
  const activeMessages = chat.activeConversation?.messages;
  const imageCount = useMemo(
    () => countConversationImages(activeMessages),
    [activeMessages],
  );
  // The media sheet opens from the header's icon and from the question whose picture failed.
  const [mediaOpen, setMediaOpen] = useState(false);
  const unansweredId = unansweredQuestionId(chat.displayMessages as Message[]);
  // Under the question it happened to: a text question asked after a failed picture is not that failure's.
  const unansweredAt = (chat.displayMessages as Message[]).find(message => message.id === unansweredId)?.timestamp ?? 0;
  const mediaFailure = useModelFailureStore(
    s => s.failures.find(f => isMediaFailure(f) && f.severity === 'error'
      && f.conversationId === chat.activeConversationId && (f.reportedAt ?? 0) >= unansweredAt)?.title ?? null,
  );
  const [assistantSelected, setAssistantSelected] = useState(false);
  // Historical message rows are memoized. Their Retry callback must read the latest composer
  // selection even when the row itself has not re-rendered since Assistant was tapped.
  const assistantSelectedRef = useRef(assistantSelected);
  assistantSelectedRef.current = assistantSelected;

  // Collapsed Models control (shared with home): header "Models" → manager sheet.
  const [modelsManagerOpen, setModelsManagerOpen] = useState(false);
  // Which tab the model selector opens on — set from the manager row the user tapped so
  // tapping "Image" focuses the Image tab (it defaulted to Text regardless of the row).
  const [modelSelectorTab, setModelSelectorTab] = useState<
    'text' | 'image' | 'video' | 'search'
  >('text');
  const [whisperOpen, setWhisperOpen] = useState(false);
  const documents = useChatDocumentsSheet(
    chat.activeConversation,
    rootNavigation,
  );
  const [voiceOpen, setVoiceOpen] = useState(false);
  const returnToModelsRef = useRef(false);
  const reopenModelsAfterChildClose = () => {
    if (!returnToModelsRef.current) return;
    returnToModelsRef.current = false;
    setModelsManagerOpen(true);
  };
  const voiceSummary = useUiModeStore(s => s.voiceSummary);
  const whisperModelId = useWhisperStore(s => s.downloadedModelId);
  // Re-render when the remote catalog renames a speech model.
  useWithRemoteCatalog('transcription', WHISPER_MODELS);
  const remoteLabels = useActiveRemoteModelLabels();
  const videoLabel = useAppStore(s => {
    const model = s.downloadedVideoModels.find(
      m => m.id === s.activeVideoModelId,
    );
    return model ? videoModelDisplayName(model.id, model.name) : '—';
  });
  const searchLabel = useSearchModelLabel();
  const modelLabels: ModelRowLabels = {
    search: searchLabel,
    video: remoteLabels.video ?? videoLabel,
    text: chat.activeModelName || chat.activeModel?.name || '—',
    image: remoteLabels.image ?? chat.activeImageModel?.name ?? '—',
    voice: remoteLabels.voice ?? voiceSummary ?? '—',
    speech:
      remoteLabels.transcription ??
      (whisperModelId ? transcriptionModelName(whisperModelId) : undefined) ??
      '—',
  };
  const pendingModelRowRef = useRef<ModelRowType | null>(null);
  // Eject All — shared with Home via one hook (the unload side-effect lives in the
  // service, not duplicated per screen). Deferred until the sheet fully closes so
  // the confirm dialog isn't rendered under it (same pattern as the row pickers).
  const {
    isEjecting,
    hasActiveModel: hasEjectableModel,
    ejectAll,
  } = useEjectAllModels();
  const pendingEjectRef = useRef(false);
  const confirmEjectAll = () => {
    chat.setAlertState(
      showAlert(
        'Eject all models',
        'Unload all active models to free up memory?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Eject',
            style: 'destructive',
            onPress: async () => {
              chat.setAlertState(hideAlert());
              try {
                const count = await ejectAll();
                if (count > 0)
                  chat.setAlertState(
                    showAlert(
                      'Done',
                      `Unloaded ${count} model${count > 1 ? 's' : ''}`,
                    ),
                  );
              } catch {
                chat.setAlertState(
                  showAlert('Error', 'Failed to unload models'),
                );
              }
            },
          },
        ],
      ),
    );
  };
  const openModelRowNow = (type: ModelRowType) => {
    if (
      type === 'text' ||
      type === 'image' ||
      type === 'video' ||
      type === 'search'
    ) {
      setModelSelectorTab(type);
      chat.setShowModelSelector(true);
    } else if (type === 'speech') setWhisperOpen(true);
    else setVoiceOpen(true);
  };
  const openModelRow = (type: ModelRowType) => {
    // Defer opening the target sheet until the manager sheet has FULLY closed.
    // Presenting a sheet while another is still dismissing drops the present on
    // iOS, so the row tap just closed the manager and nothing opened.
    pendingModelRowRef.current = type;
    setModelsManagerOpen(false);
  };

  // Keyboard avoidance is handled by KeyboardAvoidingView behavior="padding"
  // (same as main, on both platforms). The custom androidKbPad mechanism that
  // previously lived here floated the input mid-screen, so it was removed.

  // A sheet never lands on a spoken conversation: it would cover the mic of someone whose hands are
  // busy. It waits until they stop talking.
  const talking = useSyncExternalStore(voiceSession.subscribe, isTalking);
  const [sharePromptVisible, setSharePromptVisible] = useState(false);
  const [sharePromptTrigger, setSharePromptTrigger] =
    useState<ShareVariant>('text');
  // Only the chat on screen asks: chats left open beneath it stay mounted, and each one put up a sheet of
  // its own, to be closed one by one (Nord 5, 30 Dec 2026).
  useEffect(() => {
    if (!isFocused) return undefined;
    return subscribeSharePrompt(t => {
      setSharePromptTrigger(t);
      setSharePromptVisible(true);
    });
  }, [isFocused]);

  const [proAhaVisible, setProAhaVisible] = useState(false);
  const proAhaShownThisSession = useRef(false);
  useEffect(() => {
    if (!isFocused) return undefined;
    return subscribeProPrompt(() => {
      if (proAhaShownThisSession.current) return;
      proAhaShownThisSession.current = true;
      setProAhaVisible(true);
    });
  }, [isFocused]);
  // Only ONE AttachStep mounted at a time to avoid waypoint dots/lines.

  React.useEffect(() => {
    if (!screenReaderOn && chat.activeConversation?.messages.length && isNearBottomRef.current) {
      setTimeout(() => {
        scrollToContentEnd(flatListRef.current, true);
      }, 100);
    }
  }, [chat.activeConversation?.messages.length, screenReaderOn]);

  React.useEffect(() => {
    const event =
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(event, () => {
      if (!screenReaderOn) scrollToContentEnd(flatListRef.current, true);
    });
    return () => sub.remove();
  }, [screenReaderOn]);

  // Reset scroll when switching between chat/audio interface modes
  const interfaceMode = useUiModeStore(s => s.interfaceMode);
  const prevModeRef = React.useRef(interfaceMode);
  React.useEffect(() => {
    if (prevModeRef.current !== interfaceMode) {
      prevModeRef.current = interfaceMode;
      isNearBottomRef.current = true;
      chat.setShowScrollToBottom(false);
      // FlatList re-renders via extraData; onContentSizeChange fires and scrolls.
      // Backup: scroll after items have had time to re-measure.
      setTimeout(() => {
        scrollToContentEnd(flatListRef.current, false);
      }, 300);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interfaceMode]);

  const alertEl = (
    <CustomAlert
      visible={chat.alertState.visible}
      title={chat.alertState.title}
      message={chat.alertState.message}
      buttons={chat.alertState.buttons}
      prominentMessage={chat.alertState.prominentMessage}
      onClose={() => chat.setAlertState(hideAlert())}
    />
  );
  if (
    !chat.hasActiveModel &&
    // The first chat model on its way opens the chat: ask now, it answers when it arrives.
    !chat.arrivingTextModel &&
    // Messages whose download is gone stay in view, asking for a model, never hidden behind this screen.
    !chat.queue.waiting?.pick &&
    chat.displayMessages.length === 0 &&
    !chat.isModelLoading
  ) {
    return (
      <>
        <NoModelScreen
          styles={styles}
          colors={colors}
          navigation={chat.navigation}
          hasAvailableModels={chat.hasAvailableModels}
          showModelSelector={chat.showModelSelector}
          setShowModelSelector={chat.setShowModelSelector}
          onSelectModel={chat.handleModelSelect}
          onUnloadModel={chat.handleUnloadModel}
          isModelLoading={chat.isModelLoading}
        />
        {alertEl}
      </>
    );
  }

  // Model loading is shown inline (a "Loading model" bar above the input via
  // ChatMessageArea), so the chat stays visible while a text/image model loads —
  // no full-screen takeover.

  const handleScroll = (event: any) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distFromBottom =
      contentSize.height - layoutMeasurement.height - contentOffset.y;
    isNearBottomRef.current = distFromBottom < 100;
    chat.setShowScrollToBottom(!isNearBottomRef.current);
  };

  const renderItem = ({ item, index }: { item: any; index: number }) => (
    <MessageRenderer
      item={item}
      index={index}
      displayMessagesLength={chat.displayMessages.length}
      animateLastN={chat.animateLastN}
      imageModelLoaded={chat.imageModelLoaded}
      isStreaming={chat.isStreaming}
      isGeneratingImage={chat.isGeneratingImage}
      isBusy={
        chat.isThinking ||
        chat.isCompacting ||
        chat.isGeneratingForThisConversation
      }
      showTryAgain={item.id === unansweredId}
      onTrySmarter={item.id === trySmarterId ? onTrySmarter : undefined}
      mediaFailure={mediaOpen ? null : mediaFailure}
      onMediaOptions={() => setMediaOpen(true)}
      showGenerationDetails={chat.settings.showGenerationDetails}
      onCopy={chat.handleCopyMessage}
      onRetry={message => {
        const selected = assistantSelectedRef.current;
        setAssistantSelected(false);
        return chat.handleRetryMessage(message, selected);
      }}
      onEdit={chat.handleEditMessage}
      onSelectVersion={(message, direction) => {
        const conversationId = chat.activeConversation?.id;
        // The suggested next message follows the reply it was written for: another version
        // shown means it no longer fits.
        if (
          conversationId &&
          useChatStore
            .getState()
            .selectMessageVersion(conversationId, message, direction)
        )
          useNextMessageStore.getState().clear(conversationId);
      }}
      onTranscribeAgain={chat.handleTranscribeAgain}
      onGenerateImage={chat.handleGenerateImageFromMessage}
      onImagePress={chat.handleImagePress}
      onCitationPress={source => openDocumentPage(rootNavigation, source)}
    />
  );

  // Bottom safe-area is applied on the input footer (ChatMessageArea), not here
  // — otherwise the inset stacks on top of the input's own padding and leaves a
  // gap below the bar.
  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* The living field behind the conversation: it answers touch and breathes, as on every tab. */}
      <LivingField active={isFocused} />
      <KeyboardAvoidingView
        testID="chat-screen"
        style={styles.keyboardView}
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        <ChatHeader
          styles={styles}
          colors={colors}
          activeConversation={chat.activeConversation}
          activeProject={chat.activeProject}
          navigation={chat.navigation}
          onOpenModels={() => setModelsManagerOpen(true)}
          setShowSettingsPanel={chat.setShowSettingsPanel}
          setShowProjectSelector={chat.setShowProjectSelector}
          isRemote={chat.activeModelInfo?.leavesPhone}
          modelName={chat.activeModelName || chat.activeModel?.name}
          engine={chat.activeModel?.engine}
          documentCount={documents.count}
          onOpenDocuments={documents.open}
          media={
            <MediaJobsButton
              conversationId={chat.activeConversationId}
              open={mediaOpen}
              onOpenChange={setMediaOpen}
              onStop={chat.handleStop}
              onOpenGallery={() => rootNavigation.navigate('Gallery')}
            />
          }
        />
        {documents.sheet}
        <ModelsManagerSheet
          visible={modelsManagerOpen}
          onClose={() => setModelsManagerOpen(false)}
          onClosed={() => {
            const t = pendingModelRowRef.current;
            pendingModelRowRef.current = null;
            if (t) openModelRowNow(t);
            if (pendingEjectRef.current) {
              pendingEjectRef.current = false;
              confirmEjectAll();
            }
          }}
          labels={modelLabels}
          remote={{
            text: !!chat.activeModelInfo?.leavesPhone,
            image: !!remoteLabels.image,
            voice: !!remoteLabels.voice,
            speech: !!remoteLabels.transcription,
          }}
          loadingState={{ isLoading: !!chat.isModelLoading, type: 'text' }}
          isEjecting={isEjecting}
          hasActiveModel={hasEjectableModel}
          onOpenRow={openModelRow}
          onEject={() => {
            pendingEjectRef.current = true;
            setModelsManagerOpen(false);
          }}
        />
        <WhisperPickerSheet
          visible={whisperOpen}
          onClose={() => setWhisperOpen(false)}
          onClosed={reopenModelsAfterChildClose}
          onBackToModels={() => {
            returnToModelsRef.current = true;
            setWhisperOpen(false);
          }}
        />
        <VoiceModelsSheet
          visible={voiceOpen}
          onClose={() => setVoiceOpen(false)}
          onClosed={reopenModelsAfterChildClose}
          onBackToModels={() => {
            returnToModelsRef.current = true;
            setVoiceOpen(false);
          }}
        />
        <ChatMessageArea
          assistantSelected={assistantSelected}
          onAssistantSelectedChange={setAssistantSelected}
          flatListRef={flatListRef}
          isNearBottomRef={isNearBottomRef}
          screenReaderOn={screenReaderOn}
          chat={chat}
          styles={styles}
          colors={colors}
          handleScroll={handleScroll}
          renderItem={renderItem}
          stepUp={stepUp}
          onPhotoAttached={onPhotoAttached}
        />
        <ChatModalSection
          styles={styles}
          colors={colors}
          showProjectSelector={chat.showProjectSelector}
          setShowProjectSelector={chat.setShowProjectSelector}
          showDebugPanel={chat.showDebugPanel}
          setShowDebugPanel={chat.setShowDebugPanel}
          showModelSelector={chat.showModelSelector}
          setShowModelSelector={chat.setShowModelSelector}
          onModelSelectorClosed={reopenModelsAfterChildClose}
          onBackToModels={() => {
            returnToModelsRef.current = true;
            chat.setShowModelSelector(false);
          }}
          modelSelectorTab={modelSelectorTab}
          showSettingsPanel={chat.showSettingsPanel}
          setShowSettingsPanel={chat.setShowSettingsPanel}
          debugInfo={chat.debugInfo}
          activeProject={chat.activeProject}
          activeConversation={chat.activeConversation}
          settings={chat.settings}
          projects={chat.projects}
          handleSelectProject={chat.handleSelectProject}
          handleModelSelect={chat.handleModelSelect}
          handleUnloadModel={chat.handleUnloadModel}
          handleDeleteConversation={chat.handleDeleteConversation}
          isModelLoading={chat.isModelLoading}
          imageCount={imageCount}
          activeConversationId={chat.activeConversationId}
          navigation={chat.navigation}
          viewerImageUri={chat.viewerImageUri}
          setViewerImageUri={chat.setViewerImageUri}
          handleSaveImage={chat.handleSaveImage}
          handleShareImage={chat.handleShareImage}
          isRemote={chat.activeModelInfo?.isRemote}
        />
      </KeyboardAvoidingView>
      {alertEl}
      <SharePromptSheet
        visible={sharePromptVisible && !talking}
        trigger={sharePromptTrigger}
        onClose={() => setSharePromptVisible(false)}
      />
      <ProAhaSheet
        visible={proAhaVisible && !talking}
        onClose={() => setProAhaVisible(false)}
        onRegister={() => getPro('pro-aha')}
      />
    </SafeAreaView>
  );
};
