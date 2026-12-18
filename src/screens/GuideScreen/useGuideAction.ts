/**
 * The one action under a guide topic: open it on this phone, get Pro for it, or get it where it
 * lives (the desktop app, the browser extension). A topic with nowhere to go has no button.
 */
import { useOpenScribe } from '../../hooks/useOpenScribe';
import { useFeatureOn } from '../../hooks/useFeatureSwitch';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../navigation/types';
import { useAppStore, useRemoteServerStore } from '../../stores';
import { selectHasProAccess } from '../../stores/proAccessSlice';
import { useHasRegisteredScreen } from '../../navigation/screenRegistry';
import { useGetPro } from '../../hooks/useGetPro';
import { useOpenSync } from '../../hooks/useOpenSync';
import { useOpenProTools } from '../../hooks/useOpenProTools';
import { useOtherProduct } from '../../hooks/useOtherProduct';
import type { GuideOpen, MobileGuideTopic } from './guideTopics';

export interface GuideAction {
  label: string;
  icon: string;
  /** Pro the person does not have yet: the button leads to Get Pro. */
  locked: boolean;
  external: boolean;
  onPress: () => void;
}

const OPEN_LABEL: Record<GuideOpen, string> = {
  chat: 'Start a chat',
  images: 'Make a picture',
  video: 'Make a video',
  projects: 'Open Projects',
  models: 'Open Models',
  notes: 'Open Notes',
  vault: 'Open Vault',
  sync: 'Open Sync',
  clipboard: 'Open Clipboard',
  tools: 'Open Connectors',
  assistant: 'Talk to it',
  actions: 'Open to-dos',
  entities: 'Open People',
  day: 'Open Day',
  meetings: 'Open Meetings',
  reflect: 'Open Reflect',
  replay: 'Open Replay',
  gateway: 'Open Gateway',
  search: 'Open Search',
  improve: 'Try Scribe',
};

/** Pro screens: they exist on this phone only when Pro registered them. */
const PRO_SCREEN: Partial<Record<GuideOpen, keyof RootStackParamList | string>> = {
  notes: 'Notes',
  vault: 'Vault',
  clipboard: 'Clipboard',
  assistant: 'Assistant',
  actions: 'Actions',
  entities: 'Entities',
  day: 'Day',
  meetings: 'Meetings',
  reflect: 'Reflect',
  replay: 'Replay',
  search: 'Search',
};

export function useGuideAction(): (topic: MobileGuideTopic) => GuideAction | null {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const hasPro = useAppStore(selectHasProAccess);
  const hasChatModel = useAppStore(s => Boolean(s.activeModelId));
  const hasImageModel = useAppStore(s => s.downloadedImageModels.length > 0);
  const hasVideoModel = useAppStore(s => s.downloadedVideoModels.length > 0);
  const remoteMedia = useRemoteServerStore(s => s.activeRemoteMediaServerIds);
  const getPro = useGetPro();
  const { openSync } = useOpenSync();
  const openTools = useOpenProTools();
  const openScribe = useOpenScribe();
  const otherProduct = useOtherProduct('guide');
  // Turned off in Settings: its guide page has no button.
  const off: Partial<Record<GuideOpen, boolean>> = {
    vault: !useFeatureOn('vault'),
    improve: !useFeatureOn('scribe'),
    images: !useFeatureOn('images'),
    video: !useFeatureOn('video'),
    notes: !useFeatureOn('notes'),
    clipboard: !useFeatureOn('clipboard'),
    day: !useFeatureOn('day'),
    assistant: !useFeatureOn('assistant'),
  };
  const registered: Record<string, boolean> = {
    Notes: useHasRegisteredScreen('Notes'),
    Vault: useHasRegisteredScreen('Vault'),
    Clipboard: useHasRegisteredScreen('Clipboard'),
    Assistant: useHasRegisteredScreen('Assistant'),
    Actions: useHasRegisteredScreen('Actions'),
    Entities: useHasRegisteredScreen('Entities'),
    Day: useHasRegisteredScreen('Day'),
    Meetings: useHasRegisteredScreen('Meetings'),
    Reflect: useHasRegisteredScreen('Reflect'),
    Replay: useHasRegisteredScreen('Replay'),
    Search: useHasRegisteredScreen('Search'),
  };

  const go = (open: GuideOpen): void => {
    switch (open) {
      case 'chat':
        // A chat needs a model; without one, Models is where the next step is.
        if (hasChatModel) navigation.navigate('Chat', {});
        else navigation.navigate('Main', { screen: 'ModelsTab' } as never);
        return;
      case 'images':
        // Pictures need an image model; without one, the Image models are the next step.
        if (hasImageModel || remoteMedia.image) navigation.navigate('Chat', { mode: 'image' });
        else navigation.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'image' } } as never);
        return;
      case 'video':
        // With any model the chat opens: its video switch offers a video model, or the computer, as
        // this phone allows. With none, the Video models are the next step.
        if (hasVideoModel || remoteMedia.video || hasChatModel) navigation.navigate('Chat', { mode: 'video' });
        else navigation.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'video' } } as never);
        return;
      case 'projects':
        navigation.navigate('Main', { screen: 'ProjectsTab' } as never);
        return;
      case 'models':
        navigation.navigate('Main', { screen: 'ModelsTab' } as never);
        return;
      case 'sync':
        openSync();
        return;
      case 'tools':
        openTools();
        return;
      case 'improve':
        openScribe();
        return;
      case 'gateway':
        navigation.navigate('Gateway' as never);
        return;
      default: {
        const screen = PRO_SCREEN[open];
        if (screen && registered[screen]) navigation.navigate(screen as never);
        else getPro('guide');
      }
    }
  };

  return topic => {
    if (topic.open) {
      const open = topic.open;
      if (off[open]) return null;
      const locked = topic.pro && !hasPro;
      return {
        label: locked ? 'Get Pro' : OPEN_LABEL[open],
        icon: locked ? 'lock' : 'arrow-right',
        locked,
        external: false,
        onPress: () => (locked ? getPro('guide') : go(open)),
      };
    }
    // It lives in another app: Get it, or Open when that app is already paired (the shared rule).
    if (topic.get && topic.get !== 'mobile') return { ...otherProduct(topic.get), locked: false };
    return null;
  };
}
