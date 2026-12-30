import { t } from '@offgrid/i18n';
/**
 * Remote Servers
 *
 * Point this phone at a machine that can run models it cannot: Off Grid AI Desktop on a Mac,
 * or an Ollama / LM Studio server on the same network.
 */

import { wifiReadiness } from '@offgrid/features';
import { isOnLocalNetwork } from '../utils/network';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { AppSwitch } from '../components/AppSwitch';
import { View, Text, Linking } from 'react-native';
import { ScrollView } from '../components/ScrollView';
import { ListGroup } from '../components/ListGroup';
import { TouchableOpacity } from '../components/Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme, useThemedStyles } from '../theme';
import { useRemoteServerStore, useAppStore } from '../stores';
import { ScreenHeader } from '../components/ScreenHeader';
import { Button } from '../components/Button';
import { ThinkingIndicator } from '../components/ThinkingIndicator';
import { RootStackParamList } from '../navigation/types';
import { remoteServerManager } from '../services/remoteServerManager';
import type { DiscoverableServerKind } from '../services/networkDiscovery';
import {
  CustomAlert,
  AlertState,
  initialAlertState,
  showAlert,
} from '../components/CustomAlert';
import { OFF_GRID_DESKTOP_URL } from '../constants';
import { withUtm } from '../utils/utm';
import { createStyles } from './RemoteServersScreen.styles';
import { AliveScreen } from '../components/AliveScreen';
import { WideAside } from './GuideScreen/WideAside';

const DESKTOP_URL = withUtm(OFF_GRID_DESKTOP_URL, 'remote-servers');
// Amber for a server not checked yet: the brand's palette has no amber, so it is named here.
const STATUS_AMBER = '#F59E0B';

const SCAN_KINDS: Array<{ kind: DiscoverableServerKind; label: string; port: number }> = [
  { kind: 'gateway', label: 'Off Grid AI Desktop', port: 7878 },
  { kind: 'ollama', label: 'Ollama', port: 11434 },
  { kind: 'lmstudio', label: 'LM Studio', port: 1234 },
];

type NavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'RemoteServers'
>;

export const RemoteServersScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const { servers, serverHealth, discoveredModels, activeServerId, setActiveServerId } = useRemoteServerStore();
  const autoDiscover = useAppStore(
    s => s.settings.autoDiscoverRemoteModels === true,
  );
  const updateSettings = useAppStore(s => s.updateSettings);
  const savedScanKinds = useAppStore(s => s.settings.remoteScanKinds);
  // Unset means every kind; an empty list is a choice (all off), so it stays empty.
  const scanKinds = savedScanKinds ?? SCAN_KINDS.map(item => item.kind);
  const [isScanning, setIsScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState({ completed: 0, total: 0 });
  const [scanFound, setScanFound] = useState(0);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  // Auto-check all server statuses when screen opens. The manager reads each server's saved key,
  // so an authenticated server is checked with its key rather than reported offline without it.
  useEffect(() => {
    servers.forEach(server => {
      remoteServerManager.testConnection(server.id).catch(() => { });
    });

  // Status refresh belongs to this screen-open event, not every health projection update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const scanAbort = useRef<AbortController | null>(null);
  const handleStopScan = useCallback(() => scanAbort.current?.abort(), []);
  // Leaving the screen stops the sweep rather than probing the network in the background.
  useEffect(() => () => scanAbort.current?.abort(), []);

  const handleScanNetwork = useCallback(async () => {
    // Discovery treats no kinds as every kind, so nothing chosen must mean no scan (auto-discover too).
    if (scanKinds.length === 0) return;
    const abort = new AbortController();
    scanAbort.current = abort;
    setIsScanning(true);
    setScanNote(null);
    setScanProgress({ completed: 0, total: 0 });
    setScanFound(0);
    try {
      const pendingAdds: Array<Promise<unknown>> = [];
      let keyServerId: string | null = null;
      const { found: newServers } = await remoteServerManager.scanAndReconcile({
        kinds: scanKinds,
        signal: abort.signal,
        onProgress: (completed, total) => setScanProgress({ completed, total }),
        onFound: server => {
          setScanFound(count => count + 1);
          pendingAdds.push(
            remoteServerManager.addServer({
              name: server.name,
              endpoint: server.endpoint,
              providerType: 'openai-compatible',
              ...(server.computerId ? { computerId: server.computerId } : {}),
            }).then(saved => {
              if (server.needsKey) {
                keyServerId ??= saved.id;
                return undefined;
              }
              return remoteServerManager.testConnection(saved.id);
            }),
          );
        },
      });
      await Promise.allSettled(pendingAdds);
      if (keyServerId) {
        navigation.navigate('RemoteServerEditor', { serverId: keyServerId, needsKey: true });
      }
      if (abort.signal.aborted) {
        setScanNote(
          newServers.length === 0
            ? 'Scan stopped. No new servers found.'
            : `Scan stopped. Added ${newServers.length} server${newServers.length > 1 ? 's' : ''}.`,
        );
        return;
      }
      if (newServers.length === 0 && !(await isOnLocalNetwork())) {
        // Nothing answers off Wi-Fi: name the cause, not the ports.
        setScanNote(t(wifiReadiness(false).line));
        return;
      }
      if (newServers.length === 0) {
        setScanNote(
          `No new servers answered. Check ${SCAN_KINDS.filter(item => scanKinds.includes(item.kind)).map(item => `${item.label} on port ${item.port}`).join(', ')}.`,
        );
        return;
      }
      setScanNote(
        `Added ${newServers.length} server${newServers.length > 1 ? 's' : ''}.`,
      );
    } catch (error) {
      setScanNote(
        error instanceof Error ? error.message : 'The scan could not finish.',
      );
    } finally {
      scanAbort.current = null;
      setIsScanning(false);
    }
  }, [scanKinds, navigation]);

  const handleUseServer = useCallback(
    async (server: (typeof servers)[0]) => {
      if (activeServerId === server.id) {
        remoteServerManager.clearActiveRemoteTextModel();
        return;
      }
      // A server the Wi-Fi scan added has no chosen model yet: use the first it lists.
      const listed = discoveredModels[server.id];
      const textModelId = server.mediaModels?.text ?? listed?.[0]?.id;
      if (textModelId) {
        try {
          await remoteServerManager.setActiveRemoteTextModel(server.id, textModelId);
          return;
        } catch (error) {
          setAlertState(showAlert('Could not use this model', error instanceof Error
            ? error.message : 'The server did not load the selected model.'));
          return;
        }
      }
      // In use with no model behind it cannot answer anything, so it says what is missing. A server set up
      // for other work only (pictures, speech) is still put in use, as before.
      if (serverHealth[server.id]?.isHealthy && !Object.keys(server.mediaModels ?? {}).length) {
        setAlertState(showAlert('No models to chat with', `${server.name} is connected but lists no models. Load a model on that computer, then open this screen again.`));
        return;
      }
      setActiveServerId(server.id);
    },
    [activeServerId, discoveredModels, serverHealth, setActiveServerId],
  );

  const openDesktopUrl = useCallback(() => {
    Linking.openURL(DESKTOP_URL).catch(() => {});
  }, []);

  return (
    <AliveScreen style={styles.container}>
      <ScreenHeader title="Remote servers" onBack={() => navigation.goBack()} />

      {/* Wide window: what this page gives you, beside it. */}
      <WideAside pictureIds={['phone-sync', 'phone-models']}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.content}
        >
          <Text style={styles.intro}>
            Run models this phone cannot hold. Another machine on your network
            does the work and the answer comes back here, over your own Wi-Fi.
          </Text>

          <View style={styles.card}>
            <View style={styles.cardRow}>
              <View style={styles.cardTextCol}>
                <Text style={styles.cardTitle}>Auto-discover on Wi-Fi</Text>
                {/* Describes what is happening NOW, not what the default was: the old copy read
                    "Off by default" while the switch was on. */}
                <Text style={styles.cardDesc}>
                  {autoDiscover
                    ? 'Looks for servers on your network each time you open this screen.'
                    : 'Turn this on to find servers on your network without scanning by hand.'}
                </Text>
              </View>
              <AppSwitch
                testID="auto-discover-toggle"
                value={autoDiscover}
                onValueChange={v =>
                  updateSettings({ autoDiscoverRemoteModels: v })
                }
              />
            </View>
            {/* One surface for how servers are found (hand test 60: two stacked cards). */}
            <View style={styles.cardDivider} />
            <Text style={styles.cardTitle}>Scan for</Text>
            {SCAN_KINDS.map(item => (
              <View key={item.kind} style={styles.scanKindRow}>
                <Text style={styles.cardDesc}>{item.label} ({item.port})</Text>
                <AppSwitch
                  testID={`scan-kind-${item.kind}`}
                  accessibilityLabel={`Scan for ${item.label}`}
                  value={scanKinds.includes(item.kind)}
                  // The last one on is not greyed out (it read as broken, hand test 31): turning it off
                  // leaves nothing to scan for, and Scan network says so instead.
                  disabled={isScanning}
                  onValueChange={enabled => {
                    const next = enabled
                      ? [...scanKinds, item.kind]
                      : scanKinds.filter(kind => kind !== item.kind);
                    updateSettings({ remoteScanKinds: next });
                  }}
                />
              </View>
            ))}
          </View>

          <View style={styles.actionRow}>
            {/* No `loading` prop: it swaps the label for the platform spinner, and on Android that
                glyph reads as a retry arrow - the same thing that made the chat loading bar look
                like a failure. The dots below carry the waiting instead. */}
            {/* While it scans, the same place stops it: a full sweep takes a while, and you may
                already see the server you came for. */}
            {isScanning ? (
              <Button
                title="Stop scan"
                variant="secondary"
                onPress={handleStopScan}
                size="small"
                testID="stop-scan"
                icon={<Icon name="square" size={12} color={theme.colors.textSecondary} />}
              />
            ) : (
              <Button
                title="Scan network"
                variant="secondary"
                onPress={handleScanNetwork}
                disabled={scanKinds.length === 0}
                size="small"
                testID="scan-network"
                icon={<Icon name="wifi" size={14} color={theme.colors.textSecondary} />}
              />
            )}
            <Button
              title="Add manually"
              variant="ghost"
              size="small"
              onPress={() => navigation.navigate('RemoteServerEditor')}
              testID="add-server"
              icon={<Icon name="plus" size={14} color={theme.colors.text} />}
            />
            {/* Boost is filled in already: only the person's key is left. */}
            <Button
              title="Set up Boost"
              variant="ghost"
              size="small"
              onPress={() => navigation.navigate('RemoteServerEditor', { preset: 'boost' })}
              testID="add-boost-server"
              icon={<Icon name="cloud" size={14} color={theme.colors.text} />}
            />
          </View>
          {isScanning ? (
            <View>
              <ThinkingIndicator
                text="Looking for servers on your Wi-Fi"
                textStyle={styles.scanNote}
              />
              <Text style={styles.scanNote} accessibilityRole="text" testID="scan-progress">
                {scanFound === 0 ? 'None found yet' : `${scanFound} found`} · {scanProgress.total > 0 ? Math.round((scanProgress.completed / scanProgress.total) * 100) : 0}% checked
              </Text>
            </View>
          ) : null}
          {!isScanning && scanKinds.length === 0 ? (
            <Text style={styles.scanNote}>Turn on one server type to scan for it.</Text>
          ) : null}
          {!isScanning && scanNote ? (
            <Text style={styles.scanNote}>{scanNote}</Text>
          ) : null}

          {servers.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No servers yet</Text>
              <Text style={styles.emptyText}>
                Off Grid AI Desktop serves your computer&apos;s models to this phone.
                Ollama and LM Studio work the same way.
              </Text>
              <TouchableOpacity
                style={styles.desktopLink}
                onPress={openDesktopUrl}
                accessibilityRole="link"
                accessibilityLabel="Get Off Grid AI Desktop"
              >
                <Icon name="monitor" size={14} color={theme.colors.primary} />
                <Text style={styles.desktopLinkText}>
                  Get Off Grid AI Desktop
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              <Text style={styles.sectionLabel}>Servers</Text>
              <ListGroup testID="server-list">
              {servers.map(server => {
                const isActive = activeServerId === server.id;
                const health = serverHealth[server.id];

                // The word says it; the dot lets a glance down the list find the one that works (Mac:
                // green connected, amber not yet checked, red not answering).
                // Every server is checked as this screen opens, so no answer yet means it is being checked.
                let statusText = 'Checking';
                let statusColor = STATUS_AMBER;
                if (health?.isHealthy === true) {
                  // Connected alone reads as ready. With nothing to pick, the row says so.
                  const empty = !discoveredModels[server.id]?.length && !Object.keys(server.mediaModels ?? {}).length;
                  statusText = empty ? 'Connected, no chat models' : 'Connected';
                  statusColor = empty ? STATUS_AMBER : theme.colors.primary;
                }
                else if (health?.isHealthy === false) { statusText = 'Not answering'; statusColor = theme.colors.error; }

                return (
                  <View
                    key={server.id}
                    style={styles.serverCard}
                    testID={`server-${server.id}`}
                  >
                    {/* Tapping the server chooses it. The store has always had an active server
                        and this screen never let you set one, so the only way to pick was to go
                        somewhere else. */}
                    <TouchableOpacity
                      style={styles.serverIdentity}
                      onPress={() => handleUseServer(server)}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isActive
                          ? `Stop using ${server.name}`
                          : `Use ${server.name}`
                      }
                      accessibilityState={{ selected: isActive }}
                      testID={`server-use-${server.id}`}
                    >
                      {/* A radio, as on Models: tap a row to use that server. It sits beside both lines,
                          so the status lines up under the name, not under the circle. */}
                      <Icon name={isActive ? 'check-circle' : 'circle'} size={16} color={isActive ? theme.colors.primary : theme.colors.textMuted} />
                      <View style={styles.serverText}>
                        <View style={styles.serverTopRow}>
                          <Text style={styles.serverName} numberOfLines={1}>
                            {server.name}
                          </Text>
                          {/* Only the chosen server is marked; tapping any row chooses it (its label says so). */}
                          {isActive && <Text style={styles.activeBadge}>In use</Text>}
                        </View>
                        <View style={styles.serverTopRow}>
                          <View style={[styles.statusDot, { backgroundColor: statusColor }]} testID={`server-status-dot-${server.id}`} />
                          <Text style={styles.serverEndpoint} numberOfLines={1}>
                            {statusText} · {server.endpoint}
                          </Text>
                        </View>
                      </View>
                    </TouchableOpacity>

                    {/* One action at the row's end (hand test 64): open the server. Its screen tests the
                        connection and removes it; this screen checks every server when it opens. */}
                    <TouchableOpacity
                      style={styles.serverAction}
                      onPress={() => navigation.navigate('RemoteServerEditor', { serverId: server.id })}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${server.name}`}
                      testID={`server-edit-${server.id}`}
                    >
                      <Icon name="chevron-right" size={18} color={theme.colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                );
              })}
              </ListGroup>
            </>
          )}
        </ScrollView>
      </WideAside>

      <CustomAlert
        {...alertState}
        onClose={() => setAlertState(initialAlertState)}
      />
    </AliveScreen>
  );
};
