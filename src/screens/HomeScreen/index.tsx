import { videoModelDisplayName } from '../../utils/modelHelpers';
import { useOpenScribe } from '../../hooks/useOpenScribe';
import { useAppStore } from '../../stores/appStore';
import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { View, Text, Image, Linking } from 'react-native';
import { msg, t } from '@offgrid/i18n';
import { OFF_GRID_DESKTOP_URL } from '../../constants';
import { withUtm } from '../../utils/utm';
import Animated from 'react-native-reanimated';
import { TouchableOpacity } from '../../components/Touchable';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import {
  Button,
  Card,
  CustomAlert,
  hideAlert,
  showAlert,
  ModelSelectorModal,
} from '../../components';
import { ButtonRow } from '../../components/ButtonRow';
import { AnimatedEntry } from '../../components/AnimatedEntry';
import { AnimatedPressable } from '../../components/AnimatedPressable';
import { ScreenField } from '../../components/LivingField';
import { useAliveScrollRef } from '../../components/AliveProvider';
import { ListGroup } from '../../components/ListGroup';
import { useFocusTrigger } from '../../hooks/useFocusTrigger';
import Icon from 'react-native-vector-icons/Feather';
import IconMC from 'react-native-vector-icons/MaterialCommunityIcons';
import { useThemedStyles, useTheme } from '../../theme';
import { createStyles } from './styles';
import { useHomeScreen, HomeScreenNavigationProp } from './hooks/useHomeScreen';
import { RecentConversations } from './components/RecentConversations';
import { LoadingOverlay } from './components/LoadingOverlay';
import { DesktopPromoCard } from './components/DesktopPromoCard';
import { HomePicks } from './components/HomePicks';
import { FeatureShowcase, showcaseFeatures } from './components/FeatureShowcase';
import { useIsProActive } from '../../hooks/useIsProActive';
import { useOpenProTools } from '../../hooks/useOpenProTools';
import { ConsumerIndexCard } from '../../components/models/ConsumerIndexCard';
import { ModelsSummaryRow } from '../../components/models/ModelsSummaryRow';
import {
  ModelsManagerSheet,
  ModelRowType,
  type ModelRowLabels,
} from '../../components/models/ModelsManagerSheet';
import { useSearchModelLabel } from '../../hooks/useSearchModelLabel';
import { WhisperPickerSheet } from '../../components/models/WhisperPickerSheet';
import { VoiceModelsSheet } from '../../components/models/VoiceModelsSheet';
import { useWhisperStore } from '../../stores/whisperStore';
import { WHISPER_MODELS, hardwareService } from '../../services';
import { videoPacksForPhone } from '../../services/phoneVideoPacks';
import { transcriptionModelName } from '../../services/whisperModels';
import { useWithRemoteCatalog } from '../../stores/modelCatalogStore';
import { useUiModeStore } from '../../stores/uiModeStore';
import { SLOTS, useSlot } from '../../bootstrap/slotRegistry';
import { useHasRegisteredScreen } from '../../navigation/screenRegistry';
import { useOpenSync } from '../../hooks/useOpenSync';
import { useActiveRemoteModelLabels } from '../../hooks/useActiveRemoteModelLabels';
import { contactSupport } from '../../utils/support';
import { SCROLL_DEPTH_PROPS } from '../../constants/scrollDepth';
import { useGetPro } from '../../hooks/useGetPro';
import { boostPromoVisible } from '@offgrid/models';
import { boostPromo } from '../../services/analytics/analytics';
import { useOpenBoost } from '../../hooks/useOpenBoost';
import { useWideLayout } from '../../hooks/useWideLayout';
import { SharePromptSheet } from '../../components/SharePromptSheet';
import { sharePromptAnswered, subscribeSharePrompt, waitingSharePrompt, type ShareVariant } from '../../utils/sharePrompt';

/** The private cloud offer is one of Home's cards: counted shown with Home, like the Models card with Models. */
const BoostShownOnFocus: React.FC<{ shown: boolean }> = ({ shown }) => {
  const isFocused = useIsFocused();
  useEffect(() => {
    if (shown && isFocused) boostPromo('shown', 'home');
  }, [shown, isFocused]);
  return null;
};

/** The rating ask, once the person is back on Home: over a chat it covered the message box and Send. */
const RatingAskOnFocus: React.FC<{ busy: boolean }> = ({ busy }) => {
  const isFocused = useIsFocused();
  const earned = useSyncExternalStore(subscribeSharePrompt, waitingSharePrompt);
  const [answered, setAnswered] = useState<ShareVariant | null>(null);
  const trigger = earned ?? answered ?? 'text';
  return (
    <SharePromptSheet
      visible={isFocused && !busy && earned !== null}
      trigger={trigger}
      onClose={() => {
        sharePromptAnswered();
        setAnswered(trigger);
      }}
    />
  );
};

/** Home's ways in to what your computer knows. */
const SEARCH_ROW = { screen: 'Search', offer: 'home-search', icon: 'search', title: msg('Search'), about: msg('Your computer, chats, notes and to-dos.'), testID: 'home-search-card' };
const DAY_ROW = { screen: 'Day', offer: 'home-day', icon: 'sun', title: msg('Your day'), about: msg('What you did, your to-dos and people.'), testID: 'home-day-card' };
const DAY_OFF_ROWS = [
  { screen: 'Actions', offer: 'home-todos', icon: 'check-square', title: msg('To-dos'), about: msg('What you said you would do.'), testID: 'home-todos-card' },
  { screen: 'Entities', offer: 'home-people', icon: 'users', title: msg('People'), about: msg('People, companies and projects you work with.'), testID: 'home-people-card' },
  { screen: 'Meetings', offer: 'home-meetings', icon: 'mic', title: msg('Meetings'), about: msg('What was said in your calls, from your computer.'), testID: 'home-meetings-card' },
];

type HomeScreenProps = {
  navigation: HomeScreenNavigationProp;
};

function homeModelLabels(input: {
  text?: string;
  image?: string;
  video?: string;
  voice?: string | null;
  transcription?: string | null;
  localVoice?: string | null;
  localTranscription?: string;
  search?: string;
}): ModelRowLabels {
  return {
    text: input.text ?? '—',
    image: input.image ?? '—',
    video: input.video ?? '—',
    voice: input.voice ?? input.localVoice ?? '—',
    speech: input.transcription ?? input.localTranscription ?? '—',
    search: input.search,
  };
}

/** Below this window width Home's two columns are equal; from here the side column takes two fifths. */
const EVEN_COLUMNS_BELOW = 1000;

export const HomeScreen: React.FC<HomeScreenProps> = ({ navigation }) => {
  const focusTrigger = useFocusTrigger();
  const scrollRef = useAliveScrollRef();
  const { colors, isDark } = useTheme();
  const { wide, portrait, width } = useWideLayout();
  // An open foldable: two fifths of it is too narrow to read, so the columns are equal.
  const evenColumns = width < EVEN_COLUMNS_BELOW;
  // An upright iPad's columns are tall and narrow: your picks move beside what you can do, so the two
  // columns end near the same line instead of one running on past a blank half.
  const picksBeside = wide && portrait;
  const styles = useThemedStyles(createStyles);
  const SyncHomeCard = useSlot(SLOTS.homeSyncCard);
  const HomeNotificationsButton = useSlot(SLOTS.homeNotificationsButton);
  const { isSyncUnlocked, openSync, openSyncNotifications } = useOpenSync();
  const getPro = useGetPro();
  // Notes is Pro: without it the row leads to the upgrade screen.
  const notesUnlocked = useHasRegisteredScreen('Notes');
  // Vault is Pro too, reached the same way.
  const vaultUnlocked = useHasRegisteredScreen('Vault');
  // Search, Day, To-dos and People come together.
  const memoryUnlocked = useHasRegisteredScreen('Day');
  // Turned off in Settings: its card is gone, upgrade offer included.
  const featureSwitches = useAppStore(s => s.featureSwitches);
  // To-dos and People open from Day. With Day off they need their own way in.
  const memoryRows = featureSwitches.day
    ? [SEARCH_ROW, DAY_ROW]
    : [SEARCH_ROW, ...DAY_OFF_ROWS];
  const isProActive = useIsProActive();
  const openProTools = useOpenProTools();

  const {
    pickerType,
    setPickerType,
    loadingState,
    isEjecting,
    alertState,
    setAlertState,
    downloadedModels,
    activeModelId,
    downloadedImageModels,
    activeImageModelId,
    generatedImages,
    generatedVideos,
    conversationCount,
    activeTextModelId,
    activeTextModelName,
    activeImageModel,
    recentConversations,
    // Remote model state
    remoteTextModels,
    activeRemoteTextModelId,
    activeRemoteImageModelId,
    handleSelectTextModel,
    handleUnloadTextModel,
    handleSelectImageModel,
    handleUnloadImageModel,
    // Remote model handlers
    handleEjectAll,
    canStartChat,
    startNewChat,
    continueChat,
    handleDeleteConversation,
  } = useHomeScreen(navigation);
  const galleryCounts = [
    `${generatedImages.length} ${generatedImages.length === 1 ? 'image' : 'images'}`,
    `${generatedVideos.length} ${generatedVideos.length === 1 ? 'video' : 'videos'}`,
  ];

  // ── Collapsed Models control ──────────────────────────────────────────────
  const [modelsManagerOpen, setModelsManagerOpen] = React.useState(false);
  // Action queued by the manager (open a picker, or eject) — run only after the
  // manager sheet has fully closed, so we never present a second modal while
  // this one is mid-dismiss (that wedges iOS's modal system). Run from onClosed.
  const pendingAfterCloseRef = React.useRef<(() => void) | null>(null);
  const [whisperOpen, setWhisperOpen] = React.useState(false);
  const [voiceOpen, setVoiceOpen] = React.useState(false);
  const returnToModelsRef = React.useRef(false);
  const whisperModelId = useWhisperStore(s => s.downloadedModelId);
  // Re-render when the remote catalog renames a speech model.
  useWithRemoteCatalog('transcription', WHISPER_MODELS);
  const whisperPresentCount = useWhisperStore(
    s => s.presentModelIds?.length ?? 0,
  );
  const voiceSummary = useUiModeStore(s => s.voiceSummary);
  const remoteLabels = useActiveRemoteModelLabels();

  const videoLabel = useAppStore(s => {
    const model = s.downloadedVideoModels.find(m => m.id === s.activeVideoModelId);
    return model ? videoModelDisplayName(model.id, model.name) : undefined;
  });
  const searchLabel = useSearchModelLabel();
  const modelLabels = homeModelLabels({
    search: searchLabel,
    video: remoteLabels.video ?? videoLabel,
    text: activeTextModelId ? activeTextModelName : undefined,
    image: activeImageModel?.name,
    voice: remoteLabels.voice,
    transcription: remoteLabels.transcription,
    localVoice: voiceSummary,
    localTranscription: whisperModelId ? transcriptionModelName(whisperModelId) : undefined,
  });

  // Downloaded-model counts shown in the Models card (replaces the old stats row).
  const modelCounts: Partial<Record<ModelRowType, number>> = {
    video: useAppStore(s => s.downloadedVideoModels.length),
    text: downloadedModels.length,
    image: downloadedImageModels.length,
    speech: whisperPresentCount,
    voice: voiceSummary ? 1 : 0,
  };

  const boostClosedVersion = useAppStore(s => s.boostPromoClosedVersion);
  const homeBoostShown = boostPromoVisible(boostClosedVersion);
  // The offer is one of Home's cards: counted shown with Home, like the Models card with Models.
  // Counted from a small child that reads focus, so a tab switch does not re-render all of Home.
  // The top of Home: everything it does, free and Pro, what this person has not tried first.
  const openScribe = useOpenScribe();
  // Whether this phone can make videos, once its memory is known: until then (or if it can't be read) the
  // card keeps its default words rather than guess from a fallback size.
  // "See all" on the grid lives here: the phone and wide layouts each mount their own grid.
  const [showcaseShowAll, setShowcaseShowAll] = useState(false);
  const [phoneMakesVideo, setPhoneMakesVideo] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let live = true;
    hardwareService.getDeviceInfo()
      .then(info => { if (live) setPhoneMakesVideo(videoPacksForPhone(info.totalMemory / 1024 ** 3).length > 0); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  const openBoost = useOpenBoost('home', useCallback(
    () => setAlertState(showAlert("You're offline", 'Connect to the internet to see the offer.')),
    [setAlertState],
  ));
  const showcase = showcaseFeatures(
    {
      imagesMade: generatedImages.length,
      videosMade: generatedVideos.length,
      hasVoice: (modelCounts.voice ?? 0) > 0,
      hasSpeech: (modelCounts.speech ?? 0) > 0,
      showBoost: homeBoostShown,
      phoneMakesVideo,
    },
    {
      // A picture or a clip: the chat opens in that mode (it picks the model), as the guide does. A plain
      // New chat did nothing once the models were ejected, and opened a text chat when it worked.
      image: () => (downloadedImageModels.length > 0 ? navigation.navigate('Chat', { mode: 'image' }) : presentModelSheet('image')),
      video: () => ((modelCounts.video ?? 0) > 0 ? navigation.navigate('Chat', { mode: 'video' }) : presentModelSheet('video')),
      voice: () => presentModelSheet('voice'),
      speech: () => presentModelSheet('speech'),
      documents: () => navigation.navigate('Main', { screen: 'ProjectsTab' }),
      sync: openSync,
      tools: openProTools,
      notes: () => navigation.navigate('Notes' as never),
      improve: openScribe,
      vault: () => navigation.navigate('Vault' as never),
      pro: () => getPro('home-showcase'),
      explain: topicId => navigation.navigate('GuideTopic', { id: topicId }),
      desktop: () => { Linking.openURL(withUtm(OFF_GRID_DESKTOP_URL, 'home-showcase')).catch(() => {}); },
      boost: openBoost,
    },
    isProActive,
    featureSwitches,
  );

  // Stash an action and close the manager; the action runs from the manager's
  // onClosed once it has fully dismissed — so opening a picker or the eject
  // confirmation never collides with the manager's own dismissal.
  const closeManagerThen = (action: () => void) => {
    pendingAfterCloseRef.current = action;
    setModelsManagerOpen(false);
  };

  // A picker opened from the Models sheet offers Back to it; one opened straight from Home (a carousel
  // card, a chip) has only Done, so it never shows two ways out (hand test 87).
  const [pickerFromModels, setPickerFromModels] = React.useState(false);
  const presentModelSheet = (type: ModelRowType, fromModels = false) => {
    setPickerFromModels(fromModels);
    if (type === 'text') setPickerType('text');
    else if (type === 'image') setPickerType('image');
    else if (type === 'video') setPickerType('video');
    else if (type === 'speech') setWhisperOpen(true);
    else if (type === 'search') setPickerType('search');
    else setVoiceOpen(true);
  };
  const openModelRow = (type: ModelRowType) => {
    closeManagerThen(() => presentModelSheet(type, true));
  };

  const runPendingAfterClose = () => {
    const action = pendingAfterCloseRef.current;
    pendingAfterCloseRef.current = null;
    action?.();
  };

  const reopenModelsAfterChildClose = () => {
    if (!returnToModelsRef.current) return;
    returnToModelsRef.current = false;
    setModelsManagerOpen(true);
  };
  const closeChildForModels = (close: () => void) => {
    returnToModelsRef.current = true;
    close();
  };

  // The models and, with none chosen, how to get one: first on a phone, at the top of the side column on a wide window.
  // What you can do sits below your chats and places: a way to find more, not the main thing (Mac,
  // 2026-12-20). Still while a sheet covers Home: nothing moves where you cannot see it (hand test 89).
  const showcaseGrid = (
    <FeatureShowcase
      features={showcase}
      showAll={showcaseShowAll}
      onShowAllChange={setShowcaseShowAll}
      active={pickerType === null && !modelsManagerOpen && !whisperOpen && !voiceOpen}
    />
  );
  const modelsAndSetup = (
    <>
          {/* Collapsed Models summary — tap to open the manager sheet. Both the
              text (1) and image (13) tour steps anchor here now. */}
          <AnimatedEntry index={0} staggerMs={50} trigger={focusTrigger}>
            <ModelsSummaryRow
              labels={modelLabels}
              isLoading={loadingState.isLoading}
              onPress={() => setModelsManagerOpen(true)}
              onPressType={presentModelSheet}
            />
          </AnimatedEntry>

          {/* With no model there is nothing to chat with yet: say how to get one. */}
          {activeTextModelId || activeImageModelId || remoteLabels.video || videoLabel ? null : (
            <Card style={styles.setupCard} testID="setup-card">
              <Text style={styles.setupText}>
                {downloadedModels.length > 0 || remoteTextModels.length > 0
                  ? 'Select a text, image, or video model to start'
                  : 'Choose a model here or on your network.'}
              </Text>
              <ButtonRow>
                <Button
                  title={
                    downloadedModels.length > 0 || remoteTextModels.length > 0
                      ? 'Select Model'
                      : 'Browse Models'
                  }
                  variant="outline"
                  textStyle={styles.setupMain}
                  size="small"
                  onPress={() =>
                    downloadedModels.length > 0 || remoteTextModels.length > 0
                      ? setPickerType('text')
                      : navigation.navigate('ModelsTab', { initialTab: 'text' })
                  }
                  testID="browse-models-button"
                />
                <Button
                  title="Add Remote Server"
                  variant="outline"
                  size="small"
                  onPress={() => navigation.navigate('RemoteServers')}
                  testID="add-server-button"
                />
              </ButtonRow>
            </Card>
          )}
    </>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View testID="home-screen" style={styles.scrollView}>
        <ScreenField />
        <BoostShownOnFocus shown={homeBoostShown} />
        <Animated.ScrollView
          ref={scrollRef}
          {...SCROLL_DEPTH_PROPS}
          style={styles.scrollView}
          contentContainerStyle={styles.content}
        >
          {/* The app's name and mark, its promise, and New chat as the one main action. */}
          <View style={styles.header}>
            <View style={styles.titleRow}>
              {/* The brand mark beside its name, as on desktop's sidebar: the logo was lost in 5bed503e0. */}
              <View style={styles.brand}>
                <Image
                  source={isDark ? require('../../assets/home-logo-dark.png') : require('../../assets/home-logo-light.png')}
                  style={styles.appLogo}
                  resizeMode="contain"
                  accessible={false}
                  testID="home-app-logo"
                />
                <Text style={styles.title} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit>Off Grid AI</Text>
              </View>
              <View style={styles.headerActions}>
                {/* What it does for you: every feature, and an Ask box (Mac, 2026-11-17).
                    Order: info, notifications, Pro (Mac, 2026-11-17). */}
                <TouchableOpacity
                  onPress={() => navigation.navigate('Guide')}
                  style={styles.crownButton}
                  accessibilityRole="button"
                  accessibilityLabel="What it does for you"
                  testID="home-guide-button"
                >
                  <Icon name="info" size={18} color={colors.textSecondary} />
                </TouchableOpacity>
                {HomeNotificationsButton ? (
                  <HomeNotificationsButton onOpen={openSyncNotifications} />
                ) : null}
                <TouchableOpacity
                  onPress={() => getPro('home-crown')}
                  style={styles.crownButton}
                  accessibilityRole="button"
                  accessibilityLabel="Open Off Grid AI Pro"
                >
                  <IconMC name="crown" size={18} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>
            {/* Two rows (hand check 2026-11-06: one row cut the name to "Off Grid AI…"): the name with
                its icons above, the promise with the one main action below. */}
            <View style={styles.promiseRow}>
              {/* The brand's promise, word for word (brand_tone_voice: never "nothing leaves your device"). Balanced
                  breaks keep a last word from sitting alone on Android. */}
              <Text style={styles.subtitle} textBreakStrategy="balanced">
                Your chats and files never leave your device.
              </Text>
              {/* The first chat model on its way counts: its chat opens now and answers when it arrives. */}
              {canStartChat ? (
                <Button
                  title="New chat"
                  variant="hero"
                  size="small"
                  icon={<Icon name="plus" size={16} color={colors.primary} />}
                  onPress={startNewChat}
                  style={styles.newChatButton}
                  testID="new-chat-button"
                />
              ) : null}
            </View>
          </View>

          {/* Wide (iPad, DeX): two columns that fill the window, what you do on the left and your places on
              the right, never a phone column with blank bands beside it. A phone keeps the one stack. */}
          {/* The key lays the columns out afresh when the window crosses the breakpoint (an open Fold turned
              sideways, an iPad rotated): reshaped in place, the left column kept the stacked layout's
              measurements and its grid was crushed to a sliver beside a full-width side column. */}
          <View key={wide ? 'wide' : 'stack'} style={wide ? styles.wideColumns : styles.stack}>
          <View style={wide ? [styles.wideMain, evenColumns && styles.wideEven] : styles.stack}>
          {/* What you picked in onboarding comes next, one tap from each. */}
          {picksBeside ? null : <HomePicks />}

          {wide ? null : modelsAndSetup}

          {/* Your chats lead Home: chatting is the main thing (Mac, 2026-12-20). */}
          {recentConversations.length > 0 && (
            <AnimatedEntry index={2} staggerMs={50} trigger={focusTrigger}>
              <RecentConversations
                conversations={recentConversations}
                totalCount={conversationCount}
                focusTrigger={focusTrigger}
                onContinueChat={continueChat}
                onDeleteConversation={handleDeleteConversation}
                onSeeAll={() => navigation.navigate('ChatsTab')}
              />
            </AnimatedEntry>
          )}

          {wide ? showcaseGrid : null}
          </View>
          <View style={wide ? [styles.wideSide, evenColumns && styles.wideEven] : styles.stack}>
          {wide ? modelsAndSetup : null}
          {/* After your recent work: Clipboard, Sync, Gallery, Notes and feedback in one surface with hairlines
              (desktop's one surface), not a stack of boxes. Pro's Sync slot renders bare rows. */}
          <AnimatedEntry index={5} staggerMs={50} trigger={focusTrigger}>
            <ListGroup style={styles.linksGroup} testID="home-links">
              {SyncHomeCard ? (
                <SyncHomeCard
                  isUnlocked={isSyncUnlocked}
                  onOpen={openSync}
                  onOpenClipboard={
                    featureSwitches.clipboard
                      ? () =>
                          isSyncUnlocked
                            ? navigation.navigate('Clipboard' as never)
                            : getPro('home-clipboard')
                      : undefined
                  }
                />
              ) : null}
              {/* What your computer knows, all Pro, like Notes. */}
              {memoryRows.map(row => (
                <AnimatedPressable
                  key={row.screen}
                  style={styles.galleryCard}
                  onPress={() =>
                    memoryUnlocked
                      ? navigation.navigate(row.screen as never)
                      : getPro(row.offer)
                  }
                  hapticType="selection"
                  testID={row.testID}
                  accessibilityRole="button"
                  accessibilityLabel={memoryUnlocked ? t(row.title) : t('{0}, part of Off Grid AI Pro', t(row.title))}
                >
                  <Icon name={row.icon} size={18} color={colors.textSecondary} />
                  <View style={styles.galleryCardInfo}>
                    <Text style={styles.galleryCardTitle}>{row.title}</Text>
                    <Text style={styles.galleryCardMeta} numberOfLines={2}>{row.about}</Text>
                  </View>
                  {memoryUnlocked ? null : (
                    <IconMC name="crown" size={14} color={colors.textMuted} />
                  )}
                  <Icon name="chevron-right" size={16} color={colors.textMuted} />
                </AnimatedPressable>
              ))}
              {/* Gallery holds what Images and Video made: it stays while either is on. */}
              {featureSwitches.images || featureSwitches.video ? (
              <AnimatedPressable
                style={styles.galleryCard}
                onPress={() => navigation.navigate('Gallery')}
                hapticType="selection"
                testID="home-gallery-card"
                accessibilityRole="button"
                accessibilityLabel={`Gallery, ${galleryCounts.join(', ')}`}
              >
                <Icon name="grid" size={18} color={colors.textSecondary} />
                <View style={styles.galleryCardInfo}>
                  <Text style={styles.galleryCardTitle}>Gallery</Text>
                  <Text style={styles.galleryCardMeta}>
                    {galleryCounts.join(' · ')}
                  </Text>
                </View>
                <Icon name="chevron-right" size={16} color={colors.textMuted} />
              </AnimatedPressable>
              ) : null}
              {/* Notes is Pro: a row like its neighbours; without Pro the crown says why it opens the upgrade page.
                  Switched off in Settings › Features, the row goes, like Vault's. */}
              {featureSwitches.notes ? (
              <AnimatedPressable
                style={styles.galleryCard}
                onPress={() =>
                  notesUnlocked
                    ? navigation.navigate('Notes' as never)
                    : getPro('home-notes')
                }
                hapticType="selection"
                testID="home-notes-card"
                accessibilityRole="button"
                accessibilityLabel={notesUnlocked ? 'Notes' : 'Notes, part of Off Grid AI Pro'}
              >
                <Icon name="file-text" size={18} color={colors.textSecondary} />
                <View style={styles.galleryCardInfo}>
                  <Text style={styles.galleryCardTitle}>Notes</Text>
                  <Text style={styles.galleryCardMeta} numberOfLines={2}>Write privately, with your model's help.</Text>
                </View>
                {notesUnlocked ? null : (
                  <IconMC name="crown" size={14} color={colors.textMuted} />
                )}
                <Icon name="chevron-right" size={16} color={colors.textMuted} />
              </AnimatedPressable>
              ) : null}
              {/* Vault is Pro: the same row as Notes; without Pro the crown says why it opens the upgrade page. */}
              {featureSwitches.vault ? (
                <AnimatedPressable
                  style={styles.galleryCard}
                  onPress={() =>
                    vaultUnlocked
                      ? navigation.navigate('Vault' as never)
                      : getPro('home-vault')
                  }
                  hapticType="selection"
                  testID="home-vault-card"
                  accessibilityRole="button"
                  accessibilityLabel={vaultUnlocked ? 'Vault' : 'Vault, part of Off Grid AI Pro'}
                >
                  <Icon name="lock" size={18} color={colors.textSecondary} />
                  <View style={styles.galleryCardInfo}>
                    <Text style={styles.galleryCardTitle}>Vault</Text>
                    <Text style={styles.galleryCardMeta} numberOfLines={2}>Your passwords, sealed on this phone.</Text>
                  </View>
                  {vaultUnlocked ? null : (
                    <IconMC name="crown" size={14} color={colors.textMuted} />
                  )}
                  <Icon name="chevron-right" size={16} color={colors.textMuted} />
                </AnimatedPressable>
              ) : null}
              {/* A row like its neighbours, not a row with a button in it (design philosophy: rhythm). */}
              <AnimatedPressable
                style={styles.galleryCard}
                onPress={() => {
                  contactSupport({
                    subject: '[Idea] Off Grid AI Mobile',
                    intro: 'Hi,\n\nI would like to see this in Off Grid AI Mobile:\n\n',
                  }).catch(() => undefined);
                }}
                hapticType="selection"
                testID="home-support-slack"
                accessibilityRole="button"
                accessibilityLabel="What should we build next? Tell us in Slack or by email."
              >
                <Icon name="message-square" size={18} color={colors.textSecondary} />
                <View style={styles.galleryCardInfo}>
                  <Text style={styles.galleryCardTitle}>What should we build next?</Text>
                  <Text style={styles.galleryCardMeta} numberOfLines={2}>Tell us, and it may be in the next update.</Text>
                </View>
                <IconMC name="slack" size={16} color={colors.textMuted} />
              </AnimatedPressable>
            </ListGroup>
          </AnimatedEntry>

          {/* Off Grid AI Desktop — live announcement; owns its own copy/dismiss state. */}
          <DesktopPromoCard />
          {picksBeside ? <HomePicks /> : null}
          </View>
          </View>
          {wide ? null : showcaseGrid}
          <ConsumerIndexCard />

          {/* Model Stats row removed — the per-type counts now live in the Models
              card above, and the chat count sits next to "See all". */}
        </Animated.ScrollView>
      </View>

      <ModelSelectorModal
        visible={pickerType !== null}
        initialTab={pickerType ?? 'text'}
        onClose={() => setPickerType(null)}
        onClosed={reopenModelsAfterChildClose}
        onBackToModels={pickerFromModels ? () => closeChildForModels(() => setPickerType(null)) : undefined}
        onSelectModel={handleSelectTextModel}
        onUnloadModel={handleUnloadTextModel}
        onSelectImageModel={handleSelectImageModel}
        onUnloadImageModel={handleUnloadImageModel}
        isLoading={loadingState.isLoading}
        onSelectionComplete={() => setPickerType(null)}
        onBrowseModels={tab => {
          setPickerType(null);
          navigation.navigate('ModelsTab', { initialTab: tab === 'search' ? 'embedding' : tab });
        }}
        onAddServer={() => navigation.navigate('RemoteServers')}
      />

      {/* Collapsed Models control: manager sheet + per-type pickers */}
      <ModelsManagerSheet
        visible={modelsManagerOpen}
        onClose={() => setModelsManagerOpen(false)}
        onClosed={runPendingAfterClose}
        labels={modelLabels}
        counts={modelCounts}
        remote={{
          text: !!activeRemoteTextModelId,
          image: !!activeRemoteImageModelId,
          voice: !!remoteLabels.voice,
          speech: !!remoteLabels.transcription,
        }}
        loadingState={loadingState}
        isEjecting={isEjecting}
        hasActiveModel={
          !!(
            activeModelId ||
            activeImageModelId ||
            activeRemoteTextModelId ||
            activeRemoteImageModelId
          )
        }
        onOpenRow={openModelRow}
        onEject={() => closeManagerThen(handleEjectAll)}
      />
      <WhisperPickerSheet
        visible={whisperOpen}
        onClose={() => setWhisperOpen(false)}
        onClosed={reopenModelsAfterChildClose}
        onBackToModels={pickerFromModels ? () => closeChildForModels(() => setWhisperOpen(false)) : undefined}
      />
      <VoiceModelsSheet
        visible={voiceOpen}
        onClose={() => setVoiceOpen(false)}
        onClosed={reopenModelsAfterChildClose}
        onBackToModels={pickerFromModels ? () => closeChildForModels(() => setVoiceOpen(false)) : undefined}
      />

      {/* Full-screen model-loading overlay (animated progress + rotating tips). */}
      <LoadingOverlay loadingState={loadingState} />

      <RatingAskOnFocus busy={modelsManagerOpen || whisperOpen || voiceOpen || alertState.visible} />

      {/* Custom Alert Modal */}
      <CustomAlert
        visible={alertState.visible}
        title={alertState.title}
        message={alertState.message}
        buttons={alertState.buttons}
        onClose={() => setAlertState(hideAlert())}
      />
    </SafeAreaView>
  );
};
