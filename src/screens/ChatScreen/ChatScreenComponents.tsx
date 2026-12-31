import { CHAT_ENGINE_NAMES, type ChatEngine } from '@offgrid/models';
import { EngineTag } from '../../components/EngineTag';
import { modelReadiness } from '@offgrid/features';
import { ReadinessCard } from '../../components/ReadinessLine';
import { useReadinessAction } from '../../hooks/useReadinessAction';
import { useTextModelReadiness } from '../../hooks/useTextModelReadiness';
import React from 'react';
import {
  View,
  Text,
  Modal,
  Image,
} from 'react-native';
import { ScrollView } from '../../components/ScrollView';
import { TouchableOpacity } from '../../components/Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ModelSelectorModal } from '../../components';
import { HEADER_ICON, HeaderStatusFill } from '../../components/ScreenHeader';
import { AnimatedEntry } from '../../components/AnimatedEntry';
import { createStyles } from './styles';
import { SPACING } from '../../constants';
import { useTheme } from '../../theme';
import { getSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { t } from '@offgrid/i18n';
import type { ArrivingChatModel } from '../../services/arrivingChatModel';
import { smallerArrivingModelAction } from '../../services/smallerModelOffer';
import { formatBytes } from '../../utils/formatBytes';
import { chatTitle, NEW_CHAT_TITLE } from '../../utils/chatTitle';

type StylesType = ReturnType<typeof createStyles>;
type ColorsType = ReturnType<typeof useTheme>['colors'];

export const NoModelScreen: React.FC<{
  styles: StylesType;
  colors: ColorsType;
  navigation: any;
  hasAvailableModels: boolean;
  showModelSelector: boolean;
  setShowModelSelector: (v: boolean) => void;
  onSelectModel: (model: any) => void;
  onUnloadModel: () => void;
  isModelLoading: boolean;
}> = ({ styles, colors, navigation, hasAvailableModels, showModelSelector, setShowModelSelector, onSelectModel, onUnloadModel, isModelLoading }) => (
  <SafeAreaView style={styles.container} edges={['top']}>
    <View style={styles.header}>
      <HeaderStatusFill />
      <View style={styles.headerRow}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Icon name="arrow-left" size={HEADER_ICON} color={colors.text} />
        </TouchableOpacity>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>New chat</Text>
        </View>
        <View style={styles.headerActions} />
      </View>
    </View>
    <View style={styles.noModelContainer}>
      <View style={styles.noModelIconContainer}>
        <Icon name="cpu" size={32} color={colors.textMuted} />
      </View>
      <Text style={styles.noModelTitle}>No Model Selected</Text>
      <NoModelReadiness hasAvailableModels={hasAvailableModels} onChooseModel={() => setShowModelSelector(true)} />
    </View>
    <ModelSelectorModal
      visible={showModelSelector}
      onClose={() => setShowModelSelector(false)}
      onSelectModel={onSelectModel}
      onUnloadModel={onUnloadModel}
      isLoading={isModelLoading}
    />
  </SafeAreaView>
);

/** Why the chat cannot start, and the one step: choose a model here, get one, or wake the computer. */
const NoModelReadiness: React.FC<{ hasAvailableModels: boolean; onChooseModel: () => void }> = ({
  hasAvailableModels,
  onChooseModel,
}) => {
  const { readiness, retry } = useTextModelReadiness();
  const onAction = useReadinessAction({ onChooseModel, onRetry: retry });
  // An image model alone can start a picture chat: offer to choose it, as before.
  const shown = hasAvailableModels && !readiness.also ? modelReadiness({ need: 'chat', ready: false, canChoose: true }) : readiness;
  return <ReadinessCard readiness={shown} onAction={onAction} testID="no-model-readiness" />;
};

/** What a new person can ask straight away: everyday, answered well by a small on-device model. */
export const STARTER_PROMPTS = [
  'Plan a relaxed weekend near the mountains',
  'Explain how compound interest works',
  'Write a short, kind thank-you note',
] as const;

/** The same for the small first model: ones Qwen 3.5 0.8B answered well three times out of three (30 Dec 2026). It got
 *  compound interest wrong and once answered how to boil an egg with "YES", and a wrong first answer is the one
 *  people review. */
export const QUICK_STARTER_PROMPTS = [
  'Give me three tips to sleep better',
  'Give me 5 names for a cat',
  'Write a birthday message for a friend',
] as const;

/** What an empty chat suggests: questions, pictures (image mode on) or clips (video mode on). */
export type StarterMode = 'chat' | 'image' | 'video';

export const starterMode = (mode: string): StarterMode =>
  mode === 'force' ? 'image' : mode === 'video' ? 'video' : 'chat';

const STARTERS: Record<StarterMode, { title: string; hint?: string; icon: string; prompts: readonly string[] }> = {
  chat: { title: "What's on your mind?", icon: 'message-square', prompts: STARTER_PROMPTS },
  image: {
    title: 'What should it draw?',
    hint: 'Describe a picture, or tap one to try. Pick a style below.',
    icon: 'image',
    prompts: ['A lighthouse at dusk, waves below', 'A cozy reading nook on a rainy day', 'A red fox in a snowy forest'],
  },
  video: {
    title: 'What should it film?',
    hint: 'Describe a scene, or tap one to try. Ask for a film for a longer story.',
    icon: 'film',
    prompts: ['A fox walking through fresh snow', 'Rain on a neon street at night', 'Waves on a quiet beach at sunrise'],
  },
};

export const ChatHeader: React.FC<{
  styles: StylesType;
  colors: ColorsType;
  activeConversation: any;
  activeProject: any;
  navigation: any;
  onOpenModels: () => void;
  setShowSettingsPanel: (v: boolean) => void;
  setShowProjectSelector: (v: boolean) => void;
  isRemote?: boolean;
  /** Documents attached in this chat; the Documents button shows only when there are some. */
  documentCount?: number;
  onOpenDocuments?: () => void;
  /** The model that answers in this chat. The selector names it, so you always see what you talk to;
   *  it still opens the manager for every kind of model. */
  modelName?: string;
  /** The engine it runs on, when it runs on this phone. */
  engine?: ChatEngine;
  /** The media icon: what is being made now, and the sheet about it. */
  media?: React.ReactNode;
}> = ({ styles, colors, activeConversation, activeProject, navigation, onOpenModels, setShowSettingsPanel, setShowProjectSelector, isRemote, documentCount, onOpenDocuments, modelName, engine, media }) => (
  <View style={styles.header}>
    <HeaderStatusFill />
    <View style={styles.headerRow}>
      <TouchableOpacity
        style={styles.backButton}
        onPress={() => navigation.goBack()}
        accessibilityRole="button"
        accessibilityLabel="Back"
      >
        <Icon name="arrow-left" size={HEADER_ICON} color={colors.text} />
      </TouchableOpacity>
      <View style={styles.headerLeft}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {chatTitle(activeConversation?.title || NEW_CHAT_TITLE)}
        </Text>
        <View style={styles.headerSubtitleRow}>
          <TouchableOpacity
            style={styles.modelSelector}
            onPress={onOpenModels}
            testID="model-selector"
            accessibilityRole="button"
            accessibilityLabel={`Model: ${modelName || 'none'}${engine ? `, ${CHAT_ENGINE_NAMES[engine]}` : ''}${isRemote ? ', on a remote server' : ''}. Change model`}
          >
            {isRemote && (
              <Icon name="cloud" size={12} color={colors.primary} style={styles.remoteIcon} />
            )}
            {!engine && <Icon name="layers" size={12} color={colors.textSecondary} style={styles.remoteIcon} />}
            <Text style={styles.headerSubtitle} numberOfLines={1} testID="model-loaded-indicator">
              {modelName || 'Models'}
            </Text>
            {engine && <View style={styles.headerEngine}><EngineTag engine={engine} /></View>}
            <Text style={styles.modelSelectorArrow}>▼</Text>
          </TouchableOpacity>
          <Text style={styles.headerSubtitleDivider}>·</Text>
          <TouchableOpacity
            style={[styles.headerProjectRow, styles.headerProjectTarget]}
            onPress={() => setShowProjectSelector(true)}
            accessibilityRole="button"
            accessibilityLabel={`Project: ${activeProject ? activeProject.name : 'Default'}. Change project`}
          >
            <Icon name="folder" size={11} color={colors.textMuted} />
            {/* No project picked needs no words here: a name would be cut to "…" beside the model and its engine. */}
            {activeProject && (
              <Text style={[styles.headerSubtitle, { color: colors.textMuted }]} numberOfLines={1}>{activeProject.name}</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
      <View style={styles.headerActions}>
        {media}
        {/* Pro-only Voice mode sits beside the conversation filters. Empty in free builds. */}
        {(() => { const ModeToggle = getSlot(SLOTS.chatInputModeToggle); return ModeToggle ? <ModeToggle /> : null; })()}
        {!!documentCount && onOpenDocuments && (
          <TouchableOpacity
            style={styles.iconButton}
            onPress={onOpenDocuments}
            testID="chat-documents-icon"
            accessibilityRole="button"
            accessibilityLabel={`Documents in this chat: ${documentCount}`}
          >
            <Icon name="file-text" size={16} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
        <TouchableOpacity style={styles.iconButton} onPress={() => setShowSettingsPanel(true)} testID="chat-settings-icon" accessibilityRole="button" accessibilityLabel="Chat settings" hitSlop={7}>
          <Icon name="sliders" size={16} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>
    </View>
  </View>
);

/** What an empty chat says while its first model downloads. */
function arrivingHint(model: ArrivingChatModel): string {
  if (model.noSpace) return model.noSpace;
  if (model.failed) return t('{0} stopped downloading.', model.name);
  if (model.heldBytes) return t('Download {0} to start chatting. It is {1}. Ask now, and it answers when it is ready.', model.name, formatBytes(model.heldBytes));
  const percent = Math.round(model.progress * 100);
  return model.paused
    ? t('{0} is paused at {1}%. Ask now. It answers once the download finishes.', model.name, percent)
    : t('{0} is downloading: {1}%. Ask now. It answers when it is ready.', model.name, percent);
}

export const EmptyChat: React.FC<{
  styles: StylesType;
  colors: ColorsType;
  activeModel: any;
  activeModelName?: string;
  activeProject: any;
  setShowProjectSelector: (v: boolean) => void;
  isRemote?: boolean;
  /** Sends a starter prompt through the same path as the composer. */
  onStarter?: (prompt: string) => void;
  /** What the composer is making; its starters match. */
  mode?: StarterMode;
  /** The first chat model while it downloads: the person can ask now. */
  arriving?: ArrivingChatModel | null;
  /** The chat runs on the small first model: say so, so nobody expects ChatGPT from it. */
  quickStarter?: boolean;
  /** Starts the first chat model's stopped download again. */
  onRetryArriving?: () => void;
}> = ({ styles, colors, activeModel, activeModelName, activeProject, setShowProjectSelector, isRemote, onStarter, mode = 'chat', arriving, quickStarter, onRetryArriving }) => {
  const smaller = arriving?.noSpace ? smallerArrivingModelAction(arriving) : undefined;
  const starters = STARTERS[mode];
  const prompts = mode === 'chat' && quickStarter ? QUICK_STARTER_PROMPTS : starters.prompts;
  return (
  // Taller than the room left above the keyboard, it scrolls: centred in a plain view, its icon was drawn
  // over the model's name in the header (OnePlus, 30 Dec 2026).
  <ScrollView
    keyboardAware={false}
    style={styles.emptyChatScroll}
    contentContainerStyle={styles.emptyChat}
    keyboardShouldPersistTaps="handled"
    showsVerticalScrollIndicator={false}
    testID={`empty-chat-${mode}`}
  >
    <AnimatedEntry index={0} staggerMs={60}>
      <View style={styles.emptyChatIconContainer}>
        <Icon name={starters.icon} size={32} color={colors.textMuted} />
      </View>
    </AnimatedEntry>
    <AnimatedEntry index={1} staggerMs={60}>
      <Text style={styles.emptyChatTitle}>{starters.title}</Text>
    </AnimatedEntry>
    <AnimatedEntry index={2} staggerMs={60}>
      <Text style={styles.emptyChatText} testID="empty-chat-hint">
        {/* With no model chosen yet, no name: never "Unknown". */}
        {starters.hint ?? (arriving && mode === 'chat'
          ? arrivingHint(arriving)
          : quickStarter && (activeModelName || activeModel?.name)
            ? t('This is your quick starter, {0}. It answers fast. Keep it short, and check facts.', activeModelName || activeModel?.name)
          : activeModelName || activeModel?.name
            ? t('Ask anything. {0} answers.', activeModelName || activeModel?.name)
            : 'Ask anything.')}
      </Text>
    </AnimatedEntry>
    {smaller && (
      <TouchableOpacity
        style={styles.starterChip}
        onPress={smaller.onPress}
        accessibilityRole="button"
        accessibilityLabel={smaller.label}
        testID="empty-chat-smaller-model"
      >
        <Text style={styles.starterText}>{smaller.label}</Text>
      </TouchableOpacity>
    )}
    {arriving?.heldBytes && onRetryArriving && (
      <TouchableOpacity
        style={[styles.starterChip, styles.starterChipLast]}
        onPress={onRetryArriving}
        accessibilityRole="button"
        accessibilityLabel={`Download ${arriving.name}`}
        testID="empty-chat-download"
      >
        <Text style={styles.starterText}>{t('Download ({0})', formatBytes(arriving.heldBytes))}</Text>
      </TouchableOpacity>
    )}
    {arriving?.failed && onRetryArriving && (
      <TouchableOpacity
        style={[styles.starterChip, styles.starterChipLast]}
        onPress={onRetryArriving}
        accessibilityRole="button"
        accessibilityLabel={`Retry downloading ${arriving.name}`}
        testID="empty-chat-retry-download"
      >
        <Text style={styles.starterText}>Retry download</Text>
      </TouchableOpacity>
    )}
    {onStarter && (
      <AnimatedEntry index={3} staggerMs={60}>
        {/* A new person sees what they can ask: one tap sends it. */}
        <View style={styles.starterList} testID="chat-starters">
          {prompts.map((prompt, index) => (
            <TouchableOpacity
              key={prompt}
              style={[styles.starterChip, index === prompts.length - 1 && styles.starterChipLast]}
              onPress={() => onStarter(prompt)}
              accessibilityRole="button"
              accessibilityLabel={prompt}
            >
              <Text style={styles.starterText}>{prompt}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </AnimatedEntry>
    )}
    <AnimatedEntry index={4} staggerMs={60}>
      <TouchableOpacity style={styles.projectHint} onPress={() => setShowProjectSelector(true)}>
        <Icon name="folder" size={13} color={colors.textMuted} />
        <Text style={styles.projectHintText}>
          Project: {activeProject?.name || 'Default'} · Change
        </Text>
      </TouchableOpacity>
    </AnimatedEntry>
    <AnimatedEntry index={5} staggerMs={60}>
      <Text style={styles.privacyText}>
        {isRemote
          ? 'This chat runs on a remote server, not on this phone.'
          : 'Your chats and files never leave your device.'}
      </Text>
    </AnimatedEntry>
  </ScrollView>
  );
};

export const ImageViewerModal: React.FC<{
  styles: StylesType;
  colors: ColorsType;
  viewerImageUri: string | null;
  onClose: () => void;
  onSave: () => void;
  /** Shares the picture with the Off Grid AI mark through the system share sheet. */
  onShare?: () => void;
  /** A generated picture can be reported (Play AI-generated content policy). */
  onReport?: () => void;
  /** Video is Pro: "Animate this photo" fills this slot. */
  AnimateAction?: React.ComponentType<any>;
  conversationId?: string | null;
}> = ({ styles, colors, viewerImageUri, onClose, onSave, onShare, onReport, AnimateAction, conversationId }) => {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={!!viewerImageUri} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.imageViewerContainer}>
        <TouchableOpacity style={styles.imageViewerBackdrop} activeOpacity={1} onPress={onClose} />
        {viewerImageUri && (
          <View style={styles.imageViewerContent}>
            <Image source={{ uri: viewerImageUri }} style={styles.fullscreenImage} resizeMode="contain" />
            <TouchableOpacity
              style={[styles.imageViewerClose, { top: insets.top + SPACING.md }]}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="image-viewer-close"
            >
              <Icon name="x" size={24} color={colors.text} />
            </TouchableOpacity>
            <View style={[styles.imageViewerActions, { bottom: insets.bottom + SPACING.xl }]}>
              {AnimateAction && (
                <AnimateAction
                  imagePath={viewerImageUri}
                  conversationId={conversationId}
                  onStarted={onClose}
                  buttonStyle={styles.imageViewerButton}
                  textStyle={styles.imageViewerButtonText}
                  iconColor={colors.text}
                />
              )}
              {onShare && (
                <TouchableOpacity
                  style={styles.imageViewerButton}
                  onPress={onShare}
                  accessibilityRole="button"
                  accessibilityLabel="Share"
                  testID="image-viewer-share"
                >
                  <Icon name="share" size={24} color={colors.text} />
                </TouchableOpacity>
              )}
              {onReport && (
                <TouchableOpacity
                  style={styles.imageViewerButton}
                  onPress={onReport}
                  accessibilityRole="button"
                  accessibilityLabel="Report"
                  testID="image-viewer-report"
                >
                  <Icon name="flag" size={24} color={colors.text} />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.imageViewerButton}
                onPress={onSave}
                accessibilityRole="button"
                accessibilityLabel="Save"
                testID="image-viewer-save"
              >
                <Icon name="download" size={24} color={colors.text} />
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
};
