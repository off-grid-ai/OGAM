import { activeLocale, msg, t } from '@offgrid/i18n';
import type { RootStackParamList } from '../navigation/types';

/** The four pages Settings opens (Mac, 28 Dec 2026: one long list was too much on one screen). */
export type SettingsGroupId = 'general' | 'models' | 'connections' | 'privacy';

type SettingsRoute = Extract<
  keyof RootStackParamList,
  | 'Language' | 'FeaturesSettings' | 'ModelSettings' | 'SearchModel' | 'EngineUpdates'
  | 'RemoteServers' | 'Gateway' | 'Sync' | 'SecuritySettings' | 'StorageSettings' | 'DeviceInfo'
>;

export interface SettingsRow {
  icon: string;
  title: string;
  desc: string;
  screen: SettingsRoute;
  testID?: string;
}

export interface SettingsGroup {
  id: SettingsGroupId;
  icon: string;
  title: string;
  /** What is inside, in one line. */
  desc: string;
  rows: SettingsRow[];
}

/** Sync appears once the app has it; without Pro it says so. */
export type SyncRow = 'none' | 'locked' | 'unlocked';

export function settingsGroups(sync: SyncRow): SettingsGroup[] {
  return [
    {
      id: 'general',
      icon: 'settings',
      title: msg('General'),
      desc: t('Appearance, language and features'),
      rows: [
        // The language in use, in its own name: "Deutsch".
        { icon: 'globe', title: msg('Language'), desc: activeLocale().name, screen: 'Language', testID: 'open-language' },
        { icon: 'star', title: msg('Features'), desc: t("Star what you use, switch off what you don't"), screen: 'FeaturesSettings', testID: 'open-features-settings' },
      ],
    },
    {
      id: 'models',
      icon: 'sliders',
      title: msg('Models'),
      desc: t('Replies, document search and engines'),
      rows: [
        { icon: 'sliders', title: msg('Model settings'), desc: t('Instructions, replies, and speed'), screen: 'ModelSettings', testID: 'open-model-settings' },
        // What it does for you; the model's name is one tap in, on its own screen.
        { icon: 'search', title: msg('Document search'), desc: t('How chats find the right part of a file'), screen: 'SearchModel', testID: 'open-search-model' },
        { icon: 'cpu', title: msg('Engine updates'), desc: t('What runs your models'), screen: 'EngineUpdates', testID: 'open-engine-updates' },
      ],
    },
    {
      id: 'connections',
      icon: 'wifi',
      title: msg('Connections'),
      desc: sync === 'none' ? t('Remote servers and Gateway') : t('Remote servers, Gateway and Sync'),
      rows: [
        { icon: 'wifi', title: msg('Remote servers'), desc: t('Your computer, Ollama or LM Studio'), screen: 'RemoteServers' },
        { icon: 'radio', title: msg('Gateway'), desc: t("Let your computer use this phone's model"), screen: 'Gateway', testID: 'open-gateway' },
        ...(sync === 'none' ? [] : [{
          icon: 'refresh-cw',
          title: sync === 'unlocked' ? msg('Sync') : msg('Sync with Pro'),
          desc: sync === 'unlocked' ? t('Chats and files on all your devices') : t('Chats and files on all your devices, with Pro'),
          screen: 'Sync' as const,
          testID: 'open-sync-settings',
        }]),
      ],
    },
    {
      id: 'privacy',
      icon: 'lock',
      title: msg('Privacy & storage'),
      desc: t('App lock, storage and this device'),
      rows: [
        { icon: 'lock', title: msg('Security'), desc: t('Passphrase and app lock'), screen: 'SecuritySettings' },
        { icon: 'hard-drive', title: msg('Storage'), desc: t('Models and data usage'), screen: 'StorageSettings' },
        { icon: 'smartphone', title: msg('Device information'), desc: t('Hardware and compatibility'), screen: 'DeviceInfo' },
      ],
    },
  ];
}
