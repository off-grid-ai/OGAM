import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Platform, Clipboard, AppState } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { ScrollView } from '../components/ScrollView';
import { AliveScreen } from '../components/AliveScreen';
import { ScreenHeader } from '../components/ScreenHeader';
import { TouchableOpacity } from '../components/Touchable';
import { AppSwitch } from '../components/AppSwitch';
import { Button } from '../components/Button';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { SPACING, TYPOGRAPHY } from '../constants';
import { cardSurface } from '../theme/surface';
import { useAppStore } from '../stores';
import { usePhoneGatewayStore } from '../stores/phoneGatewayStore';
import { gatewayRunModels } from '../services/phoneGatewayRuns';
import {
  newPhoneGatewayKey,
  phoneGatewayKey,
  refreshPhoneGatewayAddress,
  setPhoneGatewayEnabled,
} from '../services/phoneGateway';
import type { RootStackParamList } from '../navigation/types';
import { backgroundDownloadService } from '../services/backgroundDownloadService';

/** An icon button: the glyph is enough, the label is for screen readers. */
const RowAction: React.FC<{ icon: string; label: string; onPress: () => void; testID: string; done?: boolean }> = ({ icon, label, onPress, testID, done }) => {
  const { colors } = useTheme();
  return (
    <TouchableOpacity onPress={onPress} testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={12} style={{ padding: SPACING.sm }}>
      <Icon name={done ? 'check' : icon} size={18} color={done ? colors.primary : colors.textSecondary} />
    </TouchableOpacity>
  );
};

function useCopied(): [string | null, (what: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, (what, text) => { Clipboard.setString(text); setCopied(what); }];
}

const KIND_LABELS: Record<string, string> = {
  image: 'Image', video: 'Video', stt: 'Transcription', tts: 'Voice', embed: 'Search', rerank: 'Search',
};

/** The model behind each kind of AI but chat, one line per model and kind. */
function otherModels(): { kind: string; name: string }[] {
  const seen = new Map(gatewayRunModels().map(({ id, type }) => {
    const kind = (type && KIND_LABELS[type]) ?? 'Model';
    return [`${kind} ${id}`, { kind, name: id }];
  }));
  return [...seen.values()];
}

/**
 * Settings → Gateway. Lets the computer and other apps on the same Wi-Fi use this phone's model,
 * through the API they already speak, with a key. Off until the person turns it on.
 */
/** How often the open screen re-reads the phone's Wi-Fi address. */
const ADDRESS_REFRESH_MS = 5000;

export const GatewayScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const gateway = usePhoneGatewayStore();
  const modelName = useAppStore(s => {
    const id = s.loadedTextModelId ?? s.activeModelId;
    return id ? s.downloadedModels.find(m => m.id === id)?.name ?? null : null;
  });
  const [key, setKey] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [pending, setPending] = useState<boolean | null>(null);
  const [copied, copy] = useCopied();

  const on = pending ?? gateway.enabled;
  const running = gateway.status === 'on';
  // Phone makers' battery savers (OnePlus, Samsung, Xiaomi) freeze an app with the screen off even
  // while its notification shows. Taking the app off battery optimisation is what keeps it answering.
  const [unrestricted, setUnrestricted] = useState(true);
  useEffect(() => {
    if (Platform.OS !== 'android' || !running) return undefined;
    const check = () => { backgroundDownloadService.isBatteryOptimizationIgnored().then(setUnrestricted).catch(() => undefined); };
    check();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => sub.remove();
  }, [running]);

  useEffect(() => {
    if (!running) return undefined;
    phoneGatewayKey().then(setKey).catch(() => setKey(null));
    // The address follows the Wi-Fi: read it again when the app comes back and every few seconds
    // while this screen is open, so joining or changing a network shows the new address.
    const refresh = () => { refreshPhoneGatewayAddress().catch(() => undefined); };
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    const timer = setInterval(refresh, ADDRESS_REFRESH_MS);
    return () => { sub.remove(); clearInterval(timer); };
  }, [running]);

  const toggle = async (next: boolean) => {
    setPending(next);
    try {
      await setPhoneGatewayEnabled(next);
    } finally {
      setPending(null);
    }
  };

  const replaceKey = async () => {
    setKey(await newPhoneGatewayKey());
    setShowKey(true);
  };

  const baseUrl = gateway.address ? `http://${gateway.address}/v1` : null;
  const docsUrl = gateway.address ? `http://${gateway.address}/docs` : null;
  const status =
    gateway.status === 'starting' || (pending === true && !running) ? t('Starting…')
      : gateway.status === 'failed' ? gateway.error ?? t('It could not start.')
        : running ? (gateway.address ? t('On. Other devices on this Wi-Fi can use it.') : t('On, but this phone is not on Wi-Fi.'))
          : t('Off');
  const masked = key ? `${key.slice(0, 4)}…${key.slice(-4)}` : '…';
  const background = Platform.OS === 'ios'
    ? t('Answers while Off Grid AI is open. iPhone stops apps serving in the background.')
    : gateway.background === 'foreground_only'
      ? t('Android did not let the Gateway run in the background, so it answers while Off Grid AI is open.')
      : t('Keeps answering with the screen off, so it uses more battery. A notification shows while it is on.');

  return (
    <AliveScreen style={styles.container} edges={['top', 'bottom']} testID="gateway-screen">
      <ScreenHeader title={t('Gateway')} onBack={() => navigation.goBack()} backTestID="gateway-back" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.intro}>{t('Let your computer and other apps use this phone\'s model over Wi-Fi. They connect with a key, and nothing leaves your network.')}</Text>

        <View style={styles.group}>
          <TouchableOpacity
            style={styles.row}
            onPress={() => toggle(!on)}
            testID="gateway-row"
            accessibilityRole="switch"
            accessibilityState={{ checked: on }}
            accessibilityLabel={t("Share this phone's model")}
          >
            <Icon name="radio" size={18} color={running ? colors.primary : colors.textSecondary} />
            <View style={styles.rowText}>
              <Text style={styles.rowTitle}>{t("Share this phone's model")}</Text>
              <Text style={[styles.rowSubtitle, gateway.status === 'failed' && { color: colors.error }]} testID="gateway-status" accessibilityLiveRegion="polite">{status}</Text>
            </View>
            <AppSwitch value={on} onValueChange={toggle} testID="gateway-switch" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
          </TouchableOpacity>
        </View>

        {running && (
          <>
            <Text style={styles.label}>{t('Connect with')}</Text>
            <View style={styles.group}>
              <View style={styles.row} testID="gateway-address">
                <Icon name="wifi" size={16} color={colors.textSecondary} />
                <View style={styles.rowText}>
                  <Text style={styles.rowSubtitle}>{t('Base URL')}</Text>
                  <Text style={styles.mono} selectable>{baseUrl ?? t('Join a Wi-Fi network to get an address')}</Text>
                </View>
                {baseUrl && <RowAction icon="copy" label={t('Copy the base URL')} onPress={() => copy('url', baseUrl)} testID="gateway-copy-url" done={copied === 'url'} />}
              </View>
              <View style={[styles.row, styles.rowDivided]} testID="gateway-key">
                <Icon name="key" size={16} color={colors.textSecondary} />
                <View style={styles.rowText}>
                  <Text style={styles.rowSubtitle}>{t('Key')}</Text>
                  <Text style={styles.mono} selectable={showKey}>{showKey && key ? key : masked}</Text>
                </View>
                <RowAction icon={showKey ? 'eye-off' : 'eye'} label={showKey ? t('Hide the key') : t('Show the key')} onPress={() => setShowKey(v => !v)} testID="gateway-show-key" />
                {key && <RowAction icon="copy" label={t('Copy the key')} onPress={() => copy('key', key)} testID="gateway-copy-key" done={copied === 'key'} />}
                <RowAction icon="refresh-cw" label={t('Make a new key')} onPress={replaceKey} testID="gateway-new-key" />
              </View>
            </View>

            {docsUrl && (
              <>
                <Text style={styles.label}>{t('How to use it')}</Text>
                <View style={styles.group}>
                  <View style={styles.row} testID="gateway-docs">
                    <Icon name="book-open" size={16} color={colors.textSecondary} />
                    <View style={styles.rowText}>
                      <Text style={styles.rowSubtitle}>{t('Open this on your computer for examples you can copy')}</Text>
                      <Text style={styles.mono} selectable>{docsUrl}</Text>
                    </View>
                    <RowAction icon="copy" label={t('Copy the link to the examples')} onPress={() => copy('docs', docsUrl)} testID="gateway-copy-docs" done={copied === 'docs'} />
                  </View>
                </View>
              </>
            )}

            <Text style={styles.label}>{t('Answers with')}</Text>
            <View style={styles.group}>
              <View style={styles.row} testID="gateway-model">
                <Icon name="cpu" size={16} color={colors.textSecondary} />
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{modelName ?? t('No text model chosen')}</Text>
                  <Text style={styles.rowSubtitle}>
                    {gateway.served > 0
                      ? t('{0} requests answered since it was turned on', String(gateway.served))
                      : t('It loads when the first request arrives.')}
                  </Text>
                </View>
                {!modelName && <Button title={t('Choose')} variant="secondary" size="small" onPress={() => navigation.navigate('Main', { screen: 'ModelsTab' } as never)} testID="gateway-choose-model" />}
              </View>
              {otherModels().map(({ kind, name }) => (
                <View key={`${kind} ${name}`} style={[styles.row, styles.rowDivided]} testID={`gateway-model-${kind}`}>
                  <Icon name="cpu" size={16} color={colors.textSecondary} />
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle}>{name}</Text>
                    <Text style={styles.rowSubtitle}>{t(kind)}</Text>
                  </View>
                </View>
              ))}
              <View style={[styles.row, styles.rowDivided]}>
                <Icon name={Platform.OS === 'ios' ? 'smartphone' : 'moon'} size={16} color={unrestricted && gateway.background !== 'foreground_only' ? colors.textSecondary : colors.warning} />
                <Text style={[styles.rowSubtitle, styles.rowText]} testID="gateway-background">
                  {unrestricted ? background : t('Your phone pauses Off Grid AI when the screen turns off. Allow it to keep running, and the Gateway keeps answering.')}
                </Text>
                {!unrestricted && (
                  <Button
                    title={t('Allow')}
                    variant="secondary"
                    size="small"
                    onPress={() => backgroundDownloadService.requestBatteryOptimizationIgnore()}
                    testID="gateway-allow-background"
                  />
                )}
              </View>
            </View>
            <Text style={styles.hint}>{t('Works with any app that speaks the OpenAI API: give it the base URL and the key. Chat, pictures, video, voice and search all work, with the models chosen on this phone. One request at a time.')}</Text>
          </>
        )}
      </ScrollView>
    </AliveScreen>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: SPACING.xl, paddingBottom: SPACING.xxl },
  intro: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted, marginBottom: SPACING.md },
  group: { ...cardSurface(colors), overflow: 'hidden' as const },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.sm,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    minHeight: 44,
  },
  rowDivided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.borderLight },
  rowText: { flex: 1 },
  rowTitle: { ...TYPOGRAPHY.body, color: colors.text },
  rowSubtitle: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted },
  mono: { ...TYPOGRAPHY.meta, color: colors.text },
  label: {
    ...TYPOGRAPHY.label,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
    marginTop: SPACING.xl,
    marginBottom: SPACING.sm,
  },
  hint: { ...TYPOGRAPHY.bodySmall, color: colors.textMuted, marginTop: SPACING.md },
});
