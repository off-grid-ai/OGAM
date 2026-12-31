/**
 * Off Grid - On-Device AI Chat Application
 * Private AI assistant that runs entirely on your device
 */

import 'react-native-gesture-handler';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, LogBox } from 'react-native';
import { Pressable } from './src/components/Touchable';
import { SystemBars } from 'react-native-edge-to-edge';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationContainer, type NavigationState } from '@react-navigation/native';
import { useAppLanguage } from './src/i18n/appLanguage';
import { openPendingImprove, startScribeEntry } from './src/services/scribeEntry';
import { startDictationSetupEntry } from './src/services/dictationSetupEntry';
import { openPendingSharedMeeting, startSharedMeetingEntry } from './src/services/sharedMeetingEntry';
import {
  openPendingVaultAutofill,
  startVaultAutofillEntry,
} from './src/services/vaultAutofillEntry';
import { startProCheckoutReturn } from './src/services/proCheckout';
import { AliveProvider } from './src/components/AliveProvider';
import { AppNavigator } from './src/navigation';
import { getRegisteredScreens } from './src/navigation/screenRegistry';
import { stateForRemount } from './src/navigation/keptNavigationState';
import {
  appNavigationRef,
  useProExpiryRedirect,
} from './src/navigation/useProExpiryRedirect';
import { useTheme } from './src/theme';
import { hardwareService, modelManager, authService, knowledgeBase, remoteServerManager } from './src/services';
import logger from './src/utils/logger';
import { useAppStore, useAuthStore, useRemoteServerStore, useWhisperStore } from './src/stores';
import { useDebugLogsStore } from './src/stores/debugLogsStore';
import { initDebugLogFile, appendDebugLine, stopDebugLogFile } from './src/utils/debugLogFile';
import { saveChat } from '@ogai/react-native';
import { startStartupMemoryProbe } from './src/services/startupMemoryProbe';
import { loadProFeatures } from './src/bootstrap/loadProFeatures';
import { registerToolExtension } from './src/services/tools/extensions';
import { selfSetupExtension } from './src/services/selfSetup/selfSetupExtension';
import { folderExtension } from './src/services/folders/folderExtension';
import { hydrateDownloadStore } from './src/services/downloadHydration';
import { continueSttDownloads } from './src/services/sttDownloadRecovery';
import { continueInterruptedDownloads } from './src/services/interruptedDownloads';
import { initModelCatalog } from './src/stores/modelCatalogStore';
import { initActiveDownloadPersistence } from './src/services/activeDownloadPersistence';
import { restoreQueuedDownloads } from './src/services/restoreQueuedDownloads';
import { startBundledModel } from './src/services/bundledModel';
import { clearUnusedRecordings } from './src/services/unusedRecordings';
import { ShareCardHost } from './src/components/ShareCard/ShareCardHost';
import { startLoadPolicySync } from './src/services/loadPolicySync';
import { startModelThinkingSync } from './src/services/modelThinkingSync';
import { startNetworkReconnectWatcher, stopNetworkReconnectWatcher } from './src/services/networkReconnect';
import { restorePhoneGateway } from './src/services/phoneGateway';
import { registerCoreDownloadProviders } from './src/services/modelDownloadService/registerProviders';
import { useDownloadListeners } from './src/hooks/useDownloads';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { useSlot, SLOTS } from './src/bootstrap/slotRegistry';
import { LockScreen } from './src/screens';
import { useAppState } from './src/hooks/useAppState';
import { useDownloadStore } from './src/stores/downloadStore';
import { ErrorBoundary } from './src/components/ErrorBoundary';
import { DebugLogsScreen } from './src/components/DebugLogsScreen';
import { LoadingDots } from './src/components/LoadingDots';
import { AnalyticsConsentPrompt } from './src/components/AnalyticsConsentPrompt';
import {
  startAnalytics,
  trackScreen,
} from './src/services/analytics/analytics';
import { featureSnapshot } from './src/services/analytics/featureSnapshot';
import { usageSnapshot } from './src/services/analytics/usageSnapshot';
import { startEngineUpdateChecks } from './src/services/engineUpdates';
import { checkOtaUpdate, otaClient } from './src/services/otaUpdates';
import { startAppUpdates, startPlayUpdates } from './src/services/appUpdates';
import { startAutoSpeedTest } from './src/services/autoSpeedTest';
import { AppUpdateSheet } from './src/components/AppUpdateSheet';
import { ChoiceSheetHost } from './src/components/ChoiceSheet';

import { SPACING, TYPOGRAPHY } from './src/constants';
import { ReducedMotionConfig, ReduceMotion } from 'react-native-reanimated';
import { useReducedMotion } from './src/hooks/useReducedMotion';
LogBox.ignoreAllLogs(); // Suppress all logs

let stopStartupProbe: (() => void) | null = null;
let stopAnalytics: (() => void) | null = null;
/** The app-update listeners one startup registered; a rerun of startup removes them first. */
let stopUpdates: (() => void) | null = null;
// Every build mirrors logger output into the in-app Debug Logs viewer and the size-capped log
// file, so Report a problem carries a trace from a store build too. Log lines hold metadata only,
// never chat content (docs/ANALYTICS.md, Report a problem). The console stays dev-only (logger.ts).
{
  const fmt = (a: unknown): string => {
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  const base = { log: logger.log, warn: logger.warn, error: logger.error };
  const tap = (level: 'log' | 'warn' | 'error') => (...args: unknown[]) => {
    base[level](...args);
    const message = args.map(fmt).join(' ');
    try {
      useDebugLogsStore.getState().addLog({ timestamp: Date.now(), level, message });
    } catch { /* never break logging */ }
    // Persist to the on-device file sink so traces can be pulled over the cable
    // (RN 0.83 console logs don't reach Metro stdout or syslog). See debugLogFile.ts.
    try { appendDebugLine(level, message); } catch { /* never break logging */ }
  };
  logger.log = tap('log');
  logger.warn = tap('warn');
  logger.error = tap('error');
  initDebugLogFile();
  // Immediately after the sink exists, so the first sample lands before anything heavy runs. The app
  // was being killed by iOS at launch with the log going silent half a second in; this says where it
  // stops and what memory was doing when it did. Dev builds only (the probe is a no-op elsewhere).
  stopStartupProbe = startStartupMemoryProbe();
}

const ensureRemoteServerStoreHydrated = async () => {
  const persistApi = useRemoteServerStore.persist;
  if (!persistApi?.hasHydrated || !persistApi.rehydrate) return;
  if (!persistApi.hasHydrated()) {
    await persistApi.rehydrate();
  }
};

export function DevSyncStrip() {
  const [showHistory, setShowHistory] = useState(false);
  const [now, setNow] = useState(Date.now());
  const latest = useDebugLogsStore(state => {
    for (let i = state.logs.length - 1; i >= 0; i--) {
      if (/\[(?:BOOT-SYNC|StateSync|SYNC_DIAGNOSTIC|REPAIR)\]/i.test(state.logs[i].message)) {
        return state.logs[i];
      }
    }
    return undefined;
  });
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  const active = latest && now - latest.timestamp < 30000;
  const operation = active
    ? latest.message.replace(/^.*?\[(?:BOOT-SYNC|StateSync|SYNC_DIAGNOSTIC|REPAIR)\]\s*/i, '')
    : 'Idle';

  return (
    <>
      <Pressable
        testID="dev-sync-strip"
        accessibilityRole="button"
        accessibilityLabel={`Sync: ${operation}. Show sync operations`}
        onPress={() => setShowHistory(true)}
        style={[styles.syncStrip, { top: insets.top, backgroundColor: colors.surface, borderColor: colors.border }]}
      >
        <Text numberOfLines={1} style={[styles.syncText, { color: colors.text }]}>
          Sync: {operation}  ·  Tap for history
        </Text>
      </Pressable>
      {showHistory ? <DebugLogsScreen visible onClose={() => setShowHistory(false)} syncOnly /> : null}
    </>
  );
}

/** The OS may kill a backgrounded app: keep the open chat's KV state so it resumes warm. */
function saveChatStateOnBackground(): void {
  saveChat().catch((error) => {
    logger.warn('[App] Failed to save chat state on background:', error);
  });
}

function App() {
  // The app language, set before any screen renders. A change remounts the screens under its key (the
  // React Compiler memoizes JSX, so a redraw alone would keep the old text) and reopens the same route.
  const language = useAppLanguage();
  const still = useReducedMotion();
  const navigationState = useRef<NavigationState | undefined>(undefined);
  useEffect(() => () => {
    stopStartupProbe?.();
    stopStartupProbe = null;
    stopDebugLogFile();
  }, []);

  useDownloadListeners();
  // Reactive: when Pro is activated at runtime (license key → loadProFeatures),
  // the appRoot slot (TTS engine bridge) registers and this re-renders to mount
  // it live — no restart needed.
  const AppRoot = useSlot(SLOTS.appRoot);
  const applyPendingProRedirect = useProExpiryRedirect();
  // "Improve" from another app's selection menu or Share sheet.
  useEffect(() => {
    // Requests from outside the app (Scribe's Improve, Vault AutoFill and the dictation keyboard on Android) open their screens.
    const outside = {
      isReady: () => appNavigationRef.isReady(),
      navigate: (name: string, params?: object) =>
        (appNavigationRef.navigate as unknown as (route: string, args?: object) => void)(name, params),
      hasRoute: (name: string) => getRegisteredScreens().some(screen => screen.name === name),
    };
    const stops = [startScribeEntry(outside), startVaultAutofillEntry(outside), startDictationSetupEntry(outside), startSharedMeetingEntry(outside)];
    return () => stops.forEach(stop => stop());
  }, []);
  // Paid in the checkout sheet: its "Paste your key in the app" link opens the key field.
  useEffect(
    () =>
      startProCheckoutReturn(() => {
        if (appNavigationRef.isReady()) appNavigationRef.navigate('ProDetail', { unlock: true });
      }),
    [],
  );
  const [isInitializing, setIsInitializing] = useState(true);
  const startupGeneration = useRef(0);
  const showSyncStatusBar = useAppStore(s => s.showSyncStatusBar);
  const setDeviceInfo = useAppStore((s) => s.setDeviceInfo);
  const setModelRecommendation = useAppStore((s) => s.setModelRecommendation);
  const setDownloadedModels = useAppStore((s) => s.setDownloadedModels);
  const setDownloadedImageModels = useAppStore((s) => s.setDownloadedImageModels);

  const { colors, isDark } = useTheme();

  const {
    isEnabled: authEnabled,
    isLocked,
    setLocked,
    setLastBackgroundTime,
  } = useAuthStore();

  const reattachTextDownloadRecovery = useCallback(async () => {
    const restoredIds = await modelManager.restoreInProgressDownloads();
    modelManager.startBackgroundDownloadPolling();
    restoredIds.forEach((downloadId) => {
      modelManager.watchDownload(
        downloadId,
        async () => {
          const models = await modelManager.getDownloadedModels();
          setDownloadedModels(models);
          useDownloadStore.getState().remove(
            useDownloadStore.getState().downloadIdIndex[downloadId] ?? '',
          );
        },
        (error: Error) => {
          logger.error('[App] Restored text download failed:', error);
          useDownloadStore.getState().setStatus(downloadId, 'failed', { message: error.message });
        },
      );
    });
  }, [setDownloadedModels]);

  // Handle app state changes for auto-lock
  useAppState({
    onBackground: useCallback(() => {
      saveChatStateOnBackground();
      if (authEnabled) {
        setLastBackgroundTime(Date.now());
        setLocked(true);
      }
    }, [authEnabled, setLastBackgroundTime, setLocked]),
    onForeground: useCallback(() => {
      // Rebuild the unified store before reattaching JS listeners so restored
      // progress events map onto current download entries instead of racing hydration.
      // NOTE: restoreQueuedDownloads() is intentionally NOT called here — on a foreground
      // resume the process was never killed, so backgroundDownloadService.startQueue (the
      // in-memory FIFO) is still the live source of truth for queued items. Replaying the
      // persisted queue here would DOUBLE-issue starts that are still waiting in memory.
      // Restore is a cold-start-only concern (the queue owner is gone only after a kill).
      hydrateDownloadStore()
        .catch((error) => {
          logger.error('[App] Failed to hydrate download store on foreground:', error);
        })
        .finally(() => {
          reattachTextDownloadRecovery().catch((error) => {
            logger.error('[App] Failed to restore text downloads on foreground:', error);
          });
        });
    }, [reattachTextDownloadRecovery]),
  });

  const ensureAppStoreHydrated = useCallback(async () => {
    const persistApi = useAppStore.persist;
    if (!persistApi?.hasHydrated || !persistApi.rehydrate) return;
    if (!persistApi.hasHydrated()) {
      await persistApi.rehydrate();
    }
  }, []);

  /**
   * Download-state recovery — the chain that reads/repairs the native download DB. Ordered
   * internally exactly as before (hydrate → reattach → register providers → restore queued →
   * image reconcile → model-list refresh), but NOT awaited by the boot gate: under heavy
   * download I/O the Room read alone stalled ~10s (write-lock contention) and blanked boot.
   * Screens read reactive stores, so recovered rows/models appear when this lands.
   */
  const recoverDownloadState = useCallback(() => {
    (async () => {
      // Persist the in-flight download set for the rest of the session (idempotent) BEFORE the first
      // hydrate, so a download started this run is durably recorded and can be stranded as a
      // failed/retriable card — not vanish — if the app is hard-killed mid-transfer (iOS URLSession).
      initActiveDownloadPersistence();
      await hydrateDownloadStore().catch((error) => {
        logger.error('[App] Failed to hydrate download store during startup:', error);
      });
      await reattachTextDownloadRecovery();
      // Speech downloads Android kept going. Not awaited: it follows them until they land.
      continueSttDownloads().catch((error) => {
        logger.error('[App] Failed to continue speech downloads during startup:', error);
      });

      // Register the core download providers so the unified service is reactive for
      // any screen (registration only subscribes — no writes). NOTE: do NOT call
      // modelDownloadService.reconcile() here yet — the existing reattachTextDownload
      // Recovery (above) + the image-resume path are still the owners of post-launch
      // recovery, and running provider reconcile() alongside them = two writers to
      // downloadStore (a download one restores, the other strands). reconcile()
      // becomes the SINGLE owner only once the Download Manager consumes the service
      // and the old recovery paths are folded into the providers.
      registerCoreDownloadProviders();
      continueInterruptedDownloads();

      // Re-surface QUEUED downloads that never started before an app kill. A queued item (waiting for
      // one of the 3 concurrency slots) has no native row, so hydrateDownloadStore can't recover it —
      // it lives only in the durably-persisted queue. restore replays it through the owning provider's
      // real start (re-creating the pending row + watch); items auto-start as slots free. Runs AFTER
      // provider registration (restore dispatches to the providers) and hydrate (so it dedupes against
      // any native row that DID start). Fire-and-forget: a failure must not abort launch.
      await restoreQueuedDownloads().catch((error) => {
        logger.error('[App] Failed to restore queued downloads during startup:', error);
      });

      // The chat model that ships with the app (Play AI packs): adopt it if it has arrived, or show it
      // on its way as a download row. After hydrate, so it dedupes against a regular download of it.
      // Not awaited: it follows the packs until they land.
      startBundledModel();

      // Reconcile image model directories that finished extracting on disk but whose AsyncStorage
      // registration was lost to an app kill. Reads the (just-hydrated) download store, so it lives
      // in this chain; the closing refreshModelLists republishes any recovered models to the UI.
      const activeImageModelIds = new Set(
        Object.values(useDownloadStore.getState().downloads)
          .filter(e => e.modelType === 'image')
          .map(e => e.modelId.replace('image:', '')),
      );
      await modelManager.reconcileFinishedImageDownloads(activeImageModelIds).catch((error) => {
        logger.error('[App] Image model reconciliation failed:', error);
      });
      logger.log('[BOOT] refresh model lists');
      const { textModels, imageModels } = await modelManager.refreshModelLists();
      setDownloadedModels(textModels);
      setDownloadedImageModels(imageModels);
    })().catch((error) => {
      logger.error('[App] Download-state recovery failed:', error);
    });
  }, [
    reattachTextDownloadRecovery,
    setDownloadedModels,
    setDownloadedImageModels,
  ]);

  const initializeApp = useCallback(async (generation: number) => {
    try {
      // Models a previous "check for new models" saved. Reads the cache only; off the boot gate.
      initModelCatalog();
      // The assistant can set skills (and, with Pro, connectors) up from chat after a Set it up.
      registerToolExtension(selfSetupExtension);
      // Files in the folders picked on this phone (+ › Folder in a chat).
      registerToolExtension(folderExtension);

      // Ensure persisted download metadata is loaded before restore logic reads it.
      logger.log('[BOOT] app store hydrate');
      await ensureAppStoreHydrated();

      // Project the persisted "aggressive model loading" setting onto the residency
      // manager (single owner of the runtime load policy) now that settings are
      // hydrated, and keep it in sync for the app's lifetime.
      startLoadPolicySync();
      // Thinking is each model's own: swap in the active model's switch and budget, now and on change.
      startModelThinkingSync();

      // Download-state recovery runs OFF the boot gate (fire-and-forget, order preserved
      // inside recoverDownloadState below): with many WorkManager downloads mid-flight the
      // native Room DB read (getActiveDownloads) sat ~9.5s behind write-lock contention
      // (device 2026-07-13, 9 active downloads) and the WHOLE app was hostage to it. The
      // download rows/badges are reactive projections — they fill in when recovery lands.
      recoverDownloadState();

      // Phase 1: Quick initialization - get app ready to show UI
      // Initialize hardware detection
      logger.log('[BOOT] device info');
      const deviceInfo = await hardwareService.getDeviceInfo();
      setDeviceInfo(deviceInfo);

      const recommendation = hardwareService.getModelRecommendation();
      setModelRecommendation(recommendation);

      // Initialize model manager and load downloaded models list
      logger.log('[BOOT] modelManager.initialize');
      await modelManager.initialize();

      // Clean up any mmproj files that were incorrectly added as standalone models
      logger.log('[BOOT] cleanup mmproj entries');
      await modelManager.cleanupMMProjEntries();

      // Scan for any models that may have been downloaded externally or
      // while the app was killed. hydrateDownloadStore (called on cold start
      // and foreground resume) repopulates in-flight downloads directly
      // from the native Room DB, replacing the old metadata-callback +
      // syncBackgroundDownloads recovery path.
      const { textModels, imageModels } = await modelManager.refreshModelLists();
      setDownloadedModels(textModels);
      setDownloadedImageModels(imageModels);

      // Ensure remote server store is hydrated before initializing providers,
      // so getServers() / activeServerId reads see persisted data.
      logger.log('[BOOT] remote server hydrate');
      await ensureRemoteServerStoreHydrated();

      // Initialize remote server providers in the background — don't block
      // the home screen while fetching models from potentially unreachable servers.
      remoteServerManager.initializeProviders()
        .catch((err) => {
          logger.error('[App] Failed to initialize remote server providers:', err);
        })
        .finally(() => {
          if (generation !== startupGeneration.current) return;
          // Recovery and provider initialization both update the registry and remote-server store.
          // Start recovery only after initialization releases those owners. A failed initialization
          // must still start the watcher so a later network recovery can repair the connection.
          startNetworkReconnectWatcher();
        });

      // Check if passphrase is set and lock app if needed
      logger.log('[BOOT] auth passphrase check');
      const hasPassphrase = await authService.hasPassphrase();
      if (hasPassphrase && authEnabled) {
        setLocked(true);
      }

      // Initialize RAG database tables
      knowledgeBase.ensureReady().catch((err) => logger.error('Failed to open the knowledge base on startup', err));
      // The document services register for chat deletions (they free index entries no chat uses).
      import('./src/services/documents').catch((err) => logger.error('Failed to start document services', err));

      try {
        // Register the private Pro entitlement provider before the first status
        // read, then activate only the capabilities that entitlement permits.
        // loadProFeatures separately projects cached credential access from a
        // Debug developer unlock; Sync reconciliation owns device admission.
        logger.log('[BOOT] load pro features');
        await loadProFeatures();
      } catch (proError) {
        logger.error('[App] Pro feature load failed, continuing without Pro:', proError);
      }

      // The Gateway comes back on if the person left it on. After Pro, or its first callers
      // hear that video and speech need Pro. Never blocks the home screen.
      restorePhoneGateway().catch(err => logger.warn('[App] Gateway did not restart:', err));

      // Show the UI immediately
      logger.log('[BOOT] startup complete');
      setIsInitializing(false);

      // Settings are hydrated: analytics starts only now, and only if the person opted in.
      stopAnalytics = startAnalytics(featureSnapshot, usageSnapshot);

      // Recordings no chat, message or queued question points to. Off the boot gate; it never throws.
      clearUnusedRecordings().catch(logger.warn);

      // Android: settle an engine pack on trial (test prompt) and look for a newer llama.cpp.
      // Off the boot gate; it never throws, and iOS does nothing here.
      startEngineUpdateChecks();

      // A newer JS bundle downloads in the background and runs from the next launch (all builds);
      // a whole new version comes as our own APK (website, GitHub) or through Google Play.
      checkOtaUpdate(__DEV__ ? null : otaClient).catch(logger.warn); // never throws
      if (generation === startupGeneration.current) {
        stopUpdates?.();
        const stops = [startAppUpdates(), startPlayUpdates(), startAutoSpeedTest()];
        stopUpdates = () => stops.forEach(stop => stop());
      }

      // Reconcile downloaded Whisper models against disk at startup. presentModelIds
      // isn't persisted (the filesystem is the source of truth), so it rehydrates
      // empty — without this scan a freshly launched app shows an already-installed
      // model (e.g. base.en) as "Download" and re-fetches the full file. Fire-and-
      // forget; the Models screen also refreshes on focus.
      useWhisperStore.getState().refreshPresentModels();

      // Models are intentionally NOT warmed at boot — a native model load is heavy
      // and contends with startup, leaving the whole app sluggish in that window.
      // They load lazily instead: the text model on chat entry / before the first
      // generation (useChatScreen + ensureModelLoaded), TTS/STT when those features
      // are first used. This keeps app launch responsive.
    } catch (error) {
      logger.error('[App] Error initializing app:', error);
      setIsInitializing(false);
    }
  }, [
    authEnabled,
    ensureAppStoreHydrated,
    recoverDownloadState,
    setDeviceInfo,
    setDownloadedImageModels,
    setDownloadedModels,
    setLocked,
    setModelRecommendation,
  ]);

  useEffect(() => {
    const generation = ++startupGeneration.current;
    initializeApp(generation);
    return () => {
      startupGeneration.current += 1;
      stopNetworkReconnectWatcher();
      stopAnalytics?.();
      stopAnalytics = null;
      stopUpdates?.();
      stopUpdates = null;
    };
  }, [initializeApp]);

  const handleUnlock = useCallback(() => {
    setLocked(false);
  }, [setLocked]);

  if (isInitializing) {
    return (
      <GestureHandlerRootView style={[styles.flex, { backgroundColor: colors.background }]}>
        <SafeAreaProvider>
          <View style={[styles.loadingContainer, { backgroundColor: colors.background }]} testID="app-loading">
            <SystemBars style={isDark ? 'light' : 'dark'} />
            <LoadingDots size={8} testID="startup-loading-dots" />
          </View>
          {__DEV__ && showSyncStatusBar ? <DevSyncStrip /> : null}
        </SafeAreaProvider>
      </GestureHandlerRootView>
    );
  }

  // Show lock screen if auth is enabled and app is locked
  if (authEnabled && isLocked) {
    return (
      <GestureHandlerRootView style={[styles.flex, { backgroundColor: colors.background }]} testID="app-locked">
        <SafeAreaProvider>
          <SystemBars style={isDark ? 'light' : 'dark'} />
          <LockScreen onUnlock={handleUnlock} />
          {__DEV__ && showSyncStatusBar ? <DevSyncStrip /> : null}
        </SafeAreaProvider>
      </GestureHandlerRootView>
    );
  }

  return (
    <GestureHandlerRootView style={styles.flex}>
      <SafeAreaProvider>
        {/* Settings > UI > Animations reaches every Reanimated animation from here. */}
        <ReducedMotionConfig mode={still ? ReduceMotion.Always : ReduceMotion.Never} />
        {/* The alive layer hears every touch and scroll on the UI thread so the living field answers. */}
        <AliveProvider>
        <SystemBars style={isDark ? 'light' : 'dark'} />
        <React.Fragment key={language.code}>
        {AppRoot ? <AppRoot /> : null}
        <NavigationContainer
          ref={appNavigationRef}
          initialState={stateForRemount(navigationState.current)}
          onReady={() => {
            applyPendingProRedirect();
            openPendingImprove().catch(() => undefined);
            openPendingVaultAutofill().catch(() => undefined);
            openPendingSharedMeeting();
            trackScreen(appNavigationRef.getCurrentRoute()?.name);
          }}
          onStateChange={state => {
            navigationState.current = state;
            applyPendingProRedirect();
            trackScreen(appNavigationRef.getCurrentRoute()?.name);
          }}
          theme={{
            dark: isDark,
            colors: {
              primary: colors.primary,
              background: colors.background,
              card: colors.surface,
              text: colors.text,
              border: colors.border,
              notification: colors.primary,
            },
            fonts: {
              regular: {
                fontFamily: 'System',
                fontWeight: '400',
              },
              medium: {
                fontFamily: 'System',
                fontWeight: '500',
              },
              bold: {
                fontFamily: 'System',
                fontWeight: '700',
              },
              heavy: {
                fontFamily: 'System',
                fontWeight: '900',
              },
            },
          }}
        >
          <AppNavigator />
        </NavigationContainer>
        <AnalyticsConsentPrompt />
        <AppUpdateSheet />
        <ChoiceSheetHost />
        <ShareCardHost />
        </React.Fragment>
        {__DEV__ && showSyncStatusBar ? <DevSyncStrip /> : null}
        </AliveProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  syncStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 1000,
    elevation: 1000,
    borderBottomWidth: 1,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
  },
  syncText: {
    fontFamily: 'Menlo',
    fontSize: TYPOGRAPHY.captionSmall.fontSize,
  },
});

// KeyboardProvider drives react-native-keyboard-controller's edge-to-edge-aware
// keyboard avoidance (used by ChatScreen). It must sit above every screen, so
// wrap the whole app once here rather than per return-branch in App().
function AppWithProviders() {
  return (
    <ErrorBoundary>
      <KeyboardProvider>
        <App />
      </KeyboardProvider>
    </ErrorBoundary>
  );
}

export default AppWithProviders;
