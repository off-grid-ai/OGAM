/**
 * The phone's "What it does for you": the shared topic list (@offgrid/models, the same words the
 * desktop guide shows) plus what is the phone's own - a Feather icon, a picture when there is a
 * good one, and the screen a topic opens here.
 */
import type { SwitchableFeature } from '@offgrid/features';
import type { ImageSourcePropType } from 'react-native';
import { MOBILE_GUIDE_GROUPS, guideTopicsFor, type GuideTopicFacts } from '@offgrid/models';

export interface GuideMedia {
  dark: ImageSourcePropType;
  light: ImageSourcePropType;
  /** Width over height, so the frame holds its shape before the picture decodes. */
  aspect: number;
  /** A short clip of it in use (a required mp4), played in place of the still. */
  clip?: number;
}

/** Where a topic leads on this phone. Pro ones lead to Get Pro until Pro is active. */
export type GuideOpen =
  | 'chat'
  /** A new chat already making pictures. */
  | 'images'
  /** A new chat already making clips. */
  | 'video'
  | 'projects'
  | 'models'
  | 'notes'
  | 'vault'
  | 'sync'
  | 'clipboard'
  | 'tools'
  /** A new chat, ready to talk (Pro). */
  | 'assistant'
  /** What your computer knows, on the phone (Pro screens). */
  | 'actions'
  | 'meetings'
  | 'reflect'
  | 'replay'
  /** Settings › Gateway: lend this phone's model to your Wi-Fi. */
  | 'gateway'
  | 'entities'
  | 'day'
  | 'search'
  /** Scribe, with a sentence to fix. */
  | 'improve';

export interface MobileGuideTopic extends GuideTopicFacts {
  group: string;
  icon: string;
  media?: GuideMedia;
  open?: GuideOpen;
}

export const GUIDE_GROUPS = MOBILE_GUIDE_GROUPS;

const ICONS: Record<string, string> = {
  'phone-chat': 'message-circle',
  'phone-images': 'image',
  'phone-vision': 'eye',
  'phone-speech': 'mic',
  'phone-documents': 'file-text',
  'phone-voice': 'volume-2',
  'phone-video': 'film',
  'phone-notes': 'edit',
  'phone-improve': 'edit-3',
  'phone-vault': 'lock',
  'phone-clipboard': 'clipboard',
  'phone-sync': 'refresh-cw',
  'phone-tools': 'terminal',
  'phone-models': 'box',
  'phone-assistant': 'mic',
  'phone-actions': 'check-square',
  'phone-entities': 'users',
  'phone-day': 'sun',
  'phone-meetings': 'mic',
  'phone-reflect': 'pie-chart',
  'phone-replay': 'film',
  'phone-gateway': 'radio',
  'phone-search': 'search',
  computer: 'monitor',
  extension: 'globe',
};

const tall = 0.85;
const DAY: GuideMedia = {
  dark: require('../../assets/guide/day-dark.webp'),
  light: require('../../assets/guide/day-light.webp'),
  aspect: 1760 / 1137,
};
const VOICE: GuideMedia = {
  dark: require('../../assets/guide/phone-voice-dark.webp'),
  light: require('../../assets/guide/phone-voice-light.webp'),
  aspect: 0.92,
};
const MEDIA: Record<string, GuideMedia> = {
  'phone-chat': {
    dark: require('../../assets/guide/phone-dark.webp'),
    light: require('../../assets/guide/phone-light.webp'),
    aspect: tall,
  },
  'phone-voice': VOICE,
  computer: DAY,
  // The Assistant is talking on the phone.
  'phone-assistant': VOICE,
  // The phone's own screens, with made-up people and to-dos.
  'phone-actions': {
    dark: require('../../assets/guide/phone-todos-dark.webp'),
    light: require('../../assets/guide/phone-todos-light.webp'),
    aspect: 600 / 802,
  },
  'phone-entities': {
    dark: require('../../assets/guide/phone-person-dark.webp'),
    light: require('../../assets/guide/phone-person-light.webp'),
    aspect: 600 / 802,
  },
  'phone-day': {
    dark: require('../../assets/guide/phone-day-dark.webp'),
    light: require('../../assets/guide/phone-day-light.webp'),
    aspect: 600 / 802,
  },
  'phone-meetings': {
    dark: require('../../assets/guide/phone-meetings-dark.webp'),
    light: require('../../assets/guide/phone-meetings-light.webp'),
    aspect: 600 / 802,
  },
  'phone-reflect': {
    dark: require('../../assets/guide/phone-reflect-dark.webp'),
    light: require('../../assets/guide/phone-reflect-light.webp'),
    aspect: 600 / 802,
  },
  'phone-gateway': {
    dark: require('../../assets/guide/phone-gateway-dark.webp'),
    light: require('../../assets/guide/phone-gateway-light.webp'),
    aspect: 600 / 802,
  },
  // Replay is what the computer saw: its own screen says it best.
  'phone-replay': DAY,
  'phone-search': {
    dark: require('../../assets/guide/phone-search-dark.webp'),
    light: require('../../assets/guide/phone-search-light.webp'),
    aspect: 600 / 802,
  },
  extension: {
    dark: require('../../assets/guide/extension-dark.webp'),
    light: require('../../assets/guide/extension-light.webp'),
    aspect: 1600 / 750,
  },
  // Real phone screens from the screen reviews (mobile/docs/review) and the release shots, cropped
  // to the part that shows the feature. One take each, so both themes show it.
  'phone-images': screen(require('../../assets/guide/phone-images.webp'), 600 / 652),
  // A real Video Studio run on iPhone through OpenRouter (17 Nov): the wait, Ready, then the film at 30 fps.
  'phone-video': screen(require('../../assets/guide/phone-video.webp'), 400 / 870, require('../../assets/guide/phone-video.mp4')),
  'phone-notes': screen(require('../../assets/guide/phone-notes.webp'), 480 / 640, require('../../assets/guide/phone-notes.mp4')),
  'phone-improve': screen(require('../../assets/guide/phone-improve.webp'), 480 / 600, require('../../assets/guide/phone-improve.mp4')),
  'phone-vault': screen(require('../../assets/guide/phone-vault.webp'), 600 / 925),
  'phone-sync': screen(require('../../assets/guide/phone-sync.webp'), 600 / 745),
  'phone-tools': screen(require('../../assets/guide/phone-tools.webp'), 600 / 802),
  'phone-models': screen(require('../../assets/guide/phone-models.webp'), 600 / 802),
  // The store shots' phone pairs (website/output/store-assets), cropped like Chat above.
  'phone-vision': {
    dark: require('../../assets/guide/phone-vision-dark.webp'),
    light: require('../../assets/guide/phone-vision-light.webp'),
    aspect: tall,
  },
  'phone-speech': {
    dark: require('../../assets/guide/phone-speech-dark.webp'),
    light: require('../../assets/guide/phone-speech-light.webp'),
    aspect: tall,
  },
  'phone-documents': {
    dark: require('../../assets/guide/phone-documents-dark.webp'),
    light: require('../../assets/guide/phone-documents-light.webp'),
    aspect: tall,
  },
  'phone-clipboard': {
    dark: require('../../assets/guide/phone-clipboard-dark.webp'),
    light: require('../../assets/guide/phone-clipboard-light.webp'),
    aspect: 1200 / 555,
  },
};

function screen(source: GuideMedia['light'], aspect: number, clip?: number): GuideMedia {
  return { dark: source, light: source, aspect, clip };
}

const OPEN: Record<string, GuideOpen> = {
  'phone-chat': 'chat',
  'phone-images': 'images',
  'phone-vision': 'chat',
  'phone-speech': 'chat',
  'phone-voice': 'chat',
  'phone-video': 'video',
  'phone-documents': 'projects',
  'phone-models': 'models',
  'phone-notes': 'notes',
  'phone-improve': 'improve',
  'phone-vault': 'vault',
  'phone-clipboard': 'clipboard',
  'phone-sync': 'sync',
  'phone-tools': 'tools',
  'phone-assistant': 'assistant',
  'phone-actions': 'actions',
  'phone-entities': 'entities',
  'phone-day': 'day',
  'phone-meetings': 'meetings',
  'phone-reflect': 'reflect',
  'phone-replay': 'replay',
  'phone-gateway': 'gateway',
  'phone-search': 'search',
};

/** Every topic this phone's guide shows, in page order within each group. */
/** Topics of a feature that can be turned off in Settings: off, the topic is gone from your picks. */
const SWITCHED_BY: Record<string, SwitchableFeature> = {
  'phone-images': 'images',
  'phone-video': 'video',
  'phone-speech': 'dictation',
  'phone-voice': 'voiceMode',
  'phone-notes': 'notes',
  'phone-improve': 'scribe',
  'phone-vault': 'vault',
  'phone-clipboard': 'clipboard',
  'phone-assistant': 'assistant',
  'phone-day': 'day',
  'phone-meetings': 'meetings',
};

/** Whether a topic's feature is on (a topic with no switch always is). */
export function topicIsOn(id: string, switches: Readonly<Record<SwitchableFeature, boolean>>): boolean {
  const feature = SWITCHED_BY[id];
  return !feature || switches[feature];
}

export function mobileGuideTopics(): MobileGuideTopic[] {
  return guideTopicsFor('mobile').map(t => ({
    ...t,
    icon: ICONS[t.id] ?? 'info',
    media: MEDIA[t.id],
    open: OPEN[t.id],
  }));
}

/** The first look under the Ask box: the topics with a picture. */
export function firstLookTopics(topics: MobileGuideTopic[], ids: readonly string[]): MobileGuideTopic[] {
  return ids
    .map(id => topics.find(t => t.id === id))
    .filter((t): t is MobileGuideTopic => Boolean(t?.media));
}
