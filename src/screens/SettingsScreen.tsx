import { AppSwitch } from '../components/AppSwitch';
import React, { useEffect, useState } from 'react';
import { View, Text, Alert } from 'react-native';
import { useWideLayout } from '../hooks/useWideLayout';
import { ScrollView } from '../components/ScrollView';
import { TouchableOpacity } from '../components/Touchable';
import { SafeAreaView } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/Feather';
import IconMC from 'react-native-vector-icons/MaterialCommunityIcons';
import {
  useNavigation,
  CommonActions,
  CompositeNavigationProp,
} from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { createStyles } from './SettingsScreen.styles';
import { SettingsAppearanceRow } from './SettingsAppearanceRow';
import { activeLocale, t } from '@offgrid/i18n';
import { SettingsCommunitySections } from './SettingsCommunitySections';
import { SettingsAnalyticsSection } from './SettingsAnalyticsSection';
import { AnimatedEntry } from '../components/AnimatedEntry';
import { AnimatedListItem } from '../components/AnimatedListItem';
import { MadeWithLove } from '../components/MadeWithLove';
import { DebugLogsScreen } from '../components/DebugLogsScreen';
import { useSettingsSections } from '../components/settings/sectionRegistry';
import { ProUpsellBanner } from '../components/settings/ProUpsellBanner';
import { useFocusTrigger } from '../hooks/useFocusTrigger';
import { useTheme, useThemedStyles } from '../theme';
import RNFS from 'react-native-fs';
import { useAppStore, useRemoteServerStore } from '../stores';
import { hardwareService } from '../services';
import { RootStackParamList, MainTabParamList } from '../navigation/types';
import { useHasRegisteredScreen } from '../navigation/screenRegistry';
import { clearProForTesting } from '../services/proLicenseService';
import { useProStatusLabel } from '../hooks/useProStatusLabel';
import { useOpenSync } from '../hooks/useOpenSync';
import { appBuildLabel, appVersion } from '../utils/appVersion';
import { ScreenHeader } from '../components/ScreenHeader';
import { contactSupport } from '../utils/support';
import { SCROLL_DEPTH_PROPS } from '../constants/scrollDepth';
import { ScreenField } from '../components/LivingField';
import { useGetPro } from '../hooks/useGetPro';

type NavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'SettingsTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

/** Developer-only: load the demo fixture and report what it added. Never throws. */
async function loadDemoData(): Promise<void> {
  try {
    const { seedDemoData } = require('../services/demoSeed');
    const { buildVoiceAttachment } = require('../components/ChatInput/voiceNoteSend');
    const result = await seedDemoData({ buildVoiceAttachment });
    const missing = result.warnings.length ? `\n\n${result.warnings.join('\n\n')}` : '';
    Alert.alert(
      result.warnings.length ? 'Demo loaded with missing documents' : 'Demo ready',
      `${result.chats} chats and ${result.documents} documents added. Existing matching demo records were kept.${missing}`,
    );
  } catch (error) {
    Alert.alert('Demo not loaded', error instanceof Error ? error.message : String(error));
  }
}

export const SettingsScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const focusTrigger = useFocusTrigger();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { wide } = useWideLayout();
  // Reactive: Pro sections registered at runtime (license-key activation re-runs
  // loadProFeatures) show up live without an app restart.
  const settingsSections = useSettingsSections();
  const hasSync = useHasRegisteredScreen('Sync');
  const { isSyncUnlocked, openSync } = useOpenSync();
  const getPro = useGetPro();
  const setOnboardingComplete = useAppStore(s => s.setOnboardingComplete);
  const themeMode = useAppStore(s => s.themeMode);
  const setThemeMode = useAppStore(s => s.setThemeMode);
  const completeChecklistStep = useAppStore(s => s.completeChecklistStep);
  const showSyncStatusBar = useAppStore(s => s.showSyncStatusBar);
  const setShowSyncStatusBar = useAppStore(s => s.setShowSyncStatusBar);
  const [showDebugLogs, setShowDebugLogs] = useState(false);
  const [isSeedingDemo, setIsSeedingDemo] = useState(false);
  const deviceInfo = useAppStore(s => s.deviceInfo);
  // Hidden once the user dismisses it, or once Pro is active (the upsell makes no
  // sense to a paid user). hasRegisteredPro only flips true after RC verification
  // (activateProByEmail / revalidatePro), so this also covers "paid and verified".
  const devProDisabled = useAppStore(s => s.devProDisabled);
  const setDevProDisabled = useAppStore(s => s.setDevProDisabled);
  const setHasRegisteredPro = useAppStore(s => s.setHasRegisteredPro);
  const { proStatusLabel } = useProStatusLabel();

  useEffect(() => {
    completeChecklistStep('exploredSettings');
  }, [completeChecklistStep]);

  const handleSendFeedback = async () => {
    const { downloadedModels, activeModelId } = useAppStore.getState();
    const { activeServerId } = useRemoteServerStore.getState();

    const fsInfo = await RNFS.getFSInfo();

    const ramGB = hardwareService.getTotalMemoryGB().toFixed(1);
    const tier = hardwareService.getDeviceTier();
    const freeGB = (fsInfo.freeSpace / (1024 * 1024 * 1024)).toFixed(1);
    const activeModel = downloadedModels.find(m => m.id === activeModelId);
    const modelLine = activeModel ? activeModel.fileName : 'None';
    const remoteServer = activeServerId ? 'Yes' : 'No';
    const deviceLine = deviceInfo
      ? `Device: ${deviceInfo.deviceModel} (${deviceInfo.systemName} ${deviceInfo.systemVersion})`
      : 'Device: Unknown';

    const details =
      `Off Grid AI v${appVersion()}\n` +
      `App: ${appBuildLabel()}\n` +
      `${deviceLine}\n` +
      `RAM: ${ramGB} GB · Tier: ${tier}\n` +
      `Model: ${modelLine}\n` +
      `Free storage: ${freeGB} GB\n` +
      `Remote server: ${remoteServer}`;
    await contactSupport({
      subject: `[Feedback] Off Grid AI v${appVersion()}`,
      intro: 'Hi,\n\n[Describe your feedback or issue here]',
      details,
    });
  };

  // DEV-only: flip the Pro auto-unlock. Disabling also clears the cached license
  // so the build behaves like a fresh free install. We flip the store flags
  // synchronously (so the UI drops Pro immediately) and do NOT auto-reload —
  // an immediate reload races the async persist write and rehydrates the old
  // Pro-active state. A manual restart applies feature load/unload (slots
  // registered at boot can't be cleanly torn down at runtime).
  const handleToggleDevPro = async () => {
    const disabling = !devProDisabled;
    if (disabling) {
      setDevProDisabled(true);
      await clearProForTesting();
      setHasRegisteredPro(false);
    } else {
      setDevProDisabled(false);
    }
    Alert.alert(
      disabling ? 'Pro disabled (DEV)' : 'Pro enabled (DEV)',
      `Restart the app to fully ${disabling ? 'unload' : 'load'} Pro features.`,
    );
  };

  const handleSeedDemo = async () => {
    if (!__DEV__ || isSeedingDemo) return;
    setIsSeedingDemo(true);
    await loadDemoData();
    setIsSeedingDemo(false);
  };

  const handleResetOnboarding = () => {
    setOnboardingComplete(false);
    // Navigate to root stack and reset to Onboarding
    // getParent() reaches the RootStack from inside the Tab navigator
    navigation.getParent()?.dispatch(
      CommonActions.reset({
        index: 0,
        routes: [{ name: 'Onboarding' }],
      }),
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* The living field behind the tab, resting while the tab is hidden. */}
      <ScreenField />
      <ScreenHeader title="Settings" variant="tab" />
      <ScrollView
        {...SCROLL_DEPTH_PROPS}
        style={styles.scrollView}
        contentContainerStyle={styles.content}
      >
        {/* Wide (iPad, DeX): two columns that fill the window, Pro and the main settings on the left, the
            rest on the right; a phone keeps the one list. */}
        {/* A new key lays the columns out afresh when an open Fold or iPad is turned: reshaped in place they keep the
            phone's widths and run off the right edge (Pixel Fold, 28 Dec 2026). */}
        <View key={wide ? 'wide' : 'stack'} style={wide ? styles.wideColumns : undefined}>
        <View style={wide ? styles.wideColumn : undefined}>
        {/* PRO Banner */}
        <ProUpsellBanner
          trigger={focusTrigger}
          onGetPro={() => getPro('settings-banner')}
          onEnterKey={() => navigation.navigate('ProDetail', { unlock: true })}
        />

        {/* Navigation Items. Appearance is the first row of the same list, not a card of its own
            (hand test 43: its own 68 pt card, label out of line with the rows). */}
          <View style={styles.navSection}>
            <SettingsAppearanceRow
              focusTrigger={focusTrigger}
              styles={styles}
              colors={colors}
              themeMode={themeMode}
              onSelect={setThemeMode}
            />
            {[
              {
                icon: 'globe',
                title: 'Language',
                // The language in use, in its own name: "Deutsch".
                desc: activeLocale().name,
                screen: 'Language' as const,
                testID: 'open-language',
              },
              {
                icon: 'star',
                title: 'Features',
                desc: t("Star what you use, switch off what you don't"),
                screen: 'FeaturesSettings' as const,
                testID: 'open-features-settings',
              },
              {
                icon: 'sliders',
                title: 'Model settings',
                desc: t('Instructions, replies, and speed'),
                screen: 'ModelSettings' as const,
                testID: 'open-model-settings',
              },
              {
                // Its own page (Back returns here), showing the same picker as Models → Search.
                icon: 'search',
                title: 'Document search',
                // What it does for you; the model's name is one tap in, on its own screen.
                desc: t('How chats find the right part of a file'),
                screen: 'SearchModel' as const,
                testID: 'open-search-model',
              },
              {
                icon: 'wifi',
                title: 'Remote servers',
                desc: t('Your computer, Ollama or LM Studio'),
                screen: 'RemoteServers' as const,
              },
              {
                icon: 'radio',
                title: 'Gateway',
                desc: t('Let your computer use this phone\'s model'),
                screen: 'Gateway' as const,
                testID: 'open-gateway',
              },
              ...(hasSync
                ? [
                    {
                      icon: 'refresh-cw',
                      title: isSyncUnlocked ? 'Sync' : 'Sync with Pro',
                      desc: isSyncUnlocked
                        ? t('Chats and files on all your devices')
                        : t('Chats and files on all your devices, with Pro'),
                      screen: 'Sync' as const,
                      testID: 'open-sync-settings',
                    },
                  ]
                : []),
              //  { icon: 'search', title: 'Web Search', desc: 'Configure search API key for reliable results', screen: 'WebSearchSettings' as const },
              {
                icon: 'lock',
                title: 'Security',
                desc: t('Passphrase and app lock'),
                screen: 'SecuritySettings' as const,
              },
              {
                icon: 'smartphone',
                title: 'Device information',
                desc: t('Hardware and compatibility'),
                screen: 'DeviceInfo' as const,
              },
              {
                icon: 'hard-drive',
                title: 'Storage',
                desc: t('Models and data usage'),
                screen: 'StorageSettings' as const,
              },
              {
                icon: 'cpu',
                title: 'Engine updates',
                desc: t('What runs your models'),
                screen: 'EngineUpdates' as const,
                testID: 'open-engine-updates',
              },
            ].map((item, index) => (
              <AnimatedListItem
                key={item.screen}
                index={index + 1}
                staggerMs={40}
                trigger={focusTrigger}
                style={styles.navItem}
                onPress={() => {
                  if (item.screen === 'Sync') openSync();
                  // Document search has one home, the Models tab's Documents; a second screen here
                  // copied it (hand test 84).
                  else if (item.screen === 'SearchModel') navigation.navigate('ModelsTab', { initialTab: 'embedding' });
                  else navigation.navigate(item.screen);
                }}
                testID={'testID' in item ? item.testID : undefined}
                // Said in words. A grouped row builds its label from its children, and on iOS an icon
                // child gives its glyph ("\uf193, Security", hand test 40) whatever label it carries.
                accessibilityRole="button"
                accessibilityLabel={`${item.title}. ${item.desc}`}
              >
                <View style={styles.navItemIcon}>
                  <Icon
                    name={item.icon}
                    size={16}
                    color={colors.textSecondary}
                  />
                </View>
                <View style={styles.navItemContent}>
                  <Text style={styles.navItemTitle}>{item.title}</Text>
                  {/* One line, so every row in the list keeps one height (design philosophy: rhythm). */}
                  <Text style={styles.navItemDesc} numberOfLines={1}>{item.desc}</Text>
                </View>
                <Icon name="chevron-right" size={16} color={colors.textMuted} />
              </AnimatedListItem>
            ))}
            {/* Pro is the last row of this list, not a card on its own (hand tests 60-62). */}
            <TouchableOpacity
              style={[styles.navItem, styles.navItemLast]}
              onPress={() => getPro('settings')}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={`Off Grid AI Pro. ${proStatusLabel}`}
            >
              <View style={styles.navItemIcon}>
                <IconMC name="crown" size={16} color={colors.textSecondary} />
              </View>
              <View style={styles.navItemContent}>
                <Text style={styles.navItemTitle}>Off Grid AI Pro</Text>
                <Text style={styles.navItemDesc}>{proStatusLabel}</Text>
              </View>
              <Icon name="chevron-right" size={16} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

        </View>
        <View style={wide ? styles.wideColumn : undefined}>
        <SettingsCommunitySections
          focusTrigger={focusTrigger}
          styles={styles}
          colors={colors}
          onSendFeedback={handleSendFeedback}
        />


        {/* Analytics: opt-in consent, what is shared, Report a problem */}
        <SettingsAnalyticsSection
          focusTrigger={focusTrigger}
          styles={styles}
          colors={colors}
          onWhatWeShare={() => navigation.navigate('AnalyticsInfo')}
        />

        {/* About */}
        <AnimatedEntry index={9} staggerMs={40} trigger={focusTrigger}>
          <View style={styles.navSection}>
            <TouchableOpacity
              style={[styles.navItem, styles.navItemLast]}
              onPress={() => navigation.navigate('About')}
              accessibilityRole="button"
              accessibilityLabel="About"
            >
              <View style={styles.navItemIcon}>
                <Icon name="info" size={16} color={colors.textSecondary} />
              </View>
              <View style={styles.navItemContent}>
                <Text style={styles.navItemTitle}>About</Text>
                <Text style={styles.navItemDesc}>
                  Version {appVersion()}
                </Text>
              </View>
              <Icon name="chevron-right" size={16} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
        </AnimatedEntry>

        {/* Pro feature sections registered at runtime by @offgrid/pro */}
        {settingsSections.map((Section, i) => (
          <Section key={Section.displayName ?? String(i)} />
        ))}

        {/* Dev-only tooling — stripped from release builds */}
        {__DEV__ && (
          <AnimatedEntry index={11} staggerMs={40} trigger={focusTrigger}>
            <View style={styles.devButtonGroup}>
              <View style={styles.devButton}>
                <Text style={styles.devButtonText}>Show sync status bar</Text>
                <AppSwitch
                  accessibilityLabel="Show sync status bar"
                  value={showSyncStatusBar}
                  onValueChange={setShowSyncStatusBar}
                />
              </View>
              <TouchableOpacity
                style={styles.devButton}
                onPress={handleSeedDemo}
                disabled={isSeedingDemo}
                accessibilityRole="button"
                accessibilityLabel={
                  isSeedingDemo ? 'Loading demo data' : 'Load demo data'
                }
                accessibilityState={{
                  disabled: isSeedingDemo,
                  busy: isSeedingDemo,
                }}
                testID="seed-demo-data"
              >
                <Icon name="database" size={14} color={colors.textMuted} />
                <Text style={styles.devButtonText}>
                  {isSeedingDemo ? 'Loading demo data...' : 'Load demo data'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.devButton}
                onPress={handleResetOnboarding}
              >
                <Icon name="rotate-ccw" size={14} color={colors.textMuted} />
                <Text style={styles.devButtonText}>Reset onboarding</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.devButton}
                onPress={() => setShowDebugLogs(true)}
              >
                <Icon name="terminal" size={14} color={colors.textMuted} />
                <Text style={styles.devButtonText}>Debug logs</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.devButton}
                onPress={handleToggleDevPro}
              >
                <Icon
                  name={devProDisabled ? 'unlock' : 'lock'}
                  size={14}
                  color={colors.textMuted}
                />
                <Text style={styles.devButtonText}>
                  {devProDisabled ? 'Turn on Pro (DEV)' : 'Turn off Pro (DEV)'}
                </Text>
              </TouchableOpacity>
            </View>
          </AnimatedEntry>
        )}

        </View>
        </View>
        <MadeWithLove />
        {__DEV__ && (
          <DebugLogsScreen
            visible={showDebugLogs}
            onClose={() => setShowDebugLogs(false)}
          />
        )}
      </ScrollView>
    </SafeAreaView>
  );
};
