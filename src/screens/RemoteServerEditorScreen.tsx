import { t } from '@offgrid/i18n';
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Text, TextInput, View } from 'react-native';
import { ScrollView } from '../components/ScrollView';
import { TouchableOpacity } from '../components/Touchable';
import { AliveScreen } from '../components/AliveScreen';
import Icon from 'react-native-vector-icons/Feather';
import { useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RouteProp } from '@react-navigation/native';
import { ScreenHeader } from '../components/ScreenHeader';
import { AppSwitch } from '../components/AppSwitch';
import { Button } from '../components/Button';
import {
  CustomAlert,
  AlertState,
  initialAlertState,
  showAlert,
} from '../components/CustomAlert';
import { remoteServerManager } from '../services/remoteServerManager';
import { useRemoteServerStore } from '../stores';
import { useTheme, useThemedStyles } from '../theme';
import type { RootStackParamList } from '../navigation/types';
import { useRemoteServerForm } from '../components/RemoteServerEditor/useRemoteServerForm';
import { RemoteModelField } from '../components/RemoteServerEditor/RemoteModelField';
import { createStyles } from '../components/RemoteServerEditor/styles';
import { BOOST_SAVING, BOOST_SERVER, CLOUD_MODEL_SERVERS, cloudModelServer } from '@offgrid/models';
import { useOpenBoost } from '../hooks/useOpenBoost';
import type { RemoteModel } from '../types';

/** What the server says a text model can do, in the shape the model cards' badges read. */
function textModelCapabilities(models: RemoteModel[], id: string) {
  const model = models.find(item => item.id === id);
  if (!model) return undefined;
  return {
    vision: model.capabilities.supportsVision,
    tools: model.capabilities.supportsToolCalling,
    thinking: model.capabilities.supportsThinking,
  };
}

// Private-LAN model servers use HTTP by design. Public addresses show an explicit warning.
const PRIVATE_LAN_ENDPOINT_EXAMPLE = 'http://192.168.1.50:7878'; // NOSONAR

type Navigation = NativeStackNavigationProp<
  RootStackParamList,
  'RemoteServerEditor'
>;
type EditorRoute = RouteProp<RootStackParamList, 'RemoteServerEditor'>;

export const RemoteServerEditorScreen: React.FC = () => {
  const navigation = useNavigation<Navigation>();
  const route = useRoute<EditorRoute>();
  const server = useRemoteServerStore(s =>
    s.servers.find(item => item.id === route.params?.serverId),
  );
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [showApiKey, setShowApiKey] = useState(false);
  const [removeAlert, setRemoveAlert] = useState<AlertState>(initialAlertState);
  const close = () => navigation.goBack();
  const boost = !server && route.params?.preset === 'boost';
  const form = useRemoteServerForm({
    server,
    preset: boost ? BOOST_SERVER : undefined,
    visible: true,
    onClose: close,
  });
  const cloud = cloudModelServer(form.endpoint);
  const needsKey = route.params?.needsKey === true || boost;
  const [boostOffline, setBoostOffline] = useState(false);
  const openBoost = useOpenBoost('remote_servers', () => setBoostOffline(true));
  // Remove lives here, beside Test connection, so the list keeps one action per row (hand test 64).
  const confirmRemove = () => {
    if (!server) return;
    setRemoveAlert(
      showAlert(
        'Remove this server',
        `"${server.name}" will be removed from this phone. The server itself is not touched.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove',
            style: 'destructive',
            onPress: async () => {
              const { activeServerId, setActiveServerId } =
                useRemoteServerStore.getState();
              if (activeServerId === server.id) setActiveServerId(null);
              await remoteServerManager.removeServer(server.id);
              close();
            },
          },
        ],
      ),
    );
  };
  const apiKeyInput = useRef<TextInput>(null);
  // autoFocus during the push animation marks the field focused but leaves the iOS keyboard
  // down, so the key field takes focus once the screen has finished arriving.
  useEffect(() => {
    if (!needsKey) return undefined;
    return navigation.addListener('transitionEnd', () =>
      apiKeyInput.current?.focus(),
    );
  }, [navigation, needsKey]);

  return (
    <AliveScreen style={styles.screen} edges={['top', 'bottom']}>
      <ScreenHeader
        title={server ? 'Edit server' : boost ? 'Set up Boost' : 'Add a server'}
        onBack={close}
      />
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
      >
        {!server && !boost && !needsKey ? (
          <>
            <Text style={styles.label}>Use a cloud model with your own key</Text>
            <View style={styles.cloudRow}>
              {/* Our own cloud leads, with what it saves next to the others. */}
              <Button
                title={`${BOOST_SERVER.name} · ${BOOST_SAVING}`}
                size="small"
                variant="primary"
                testID="server-cloud-boost"
                onPress={() => navigation.replace('RemoteServerEditor', { preset: 'boost' })}
              />
              {CLOUD_MODEL_SERVERS.map(option => (
                <Button
                  key={option.id}
                  title={option.name}
                  size="small"
                  variant={cloud?.id === option.id ? 'primary' : 'outline'}
                  accessibilityState={{ selected: cloud?.id === option.id }}
                  testID={`server-cloud-${option.id}`}
                  onPress={() => {
                    form.setName(option.name);
                    form.setEndpoint(option.endpoint);
                    apiKeyInput.current?.focus();
                  }}
                />
              ))}
            </View>
          </>
        ) : null}

        <Text style={styles.label}>Server name</Text>
        <TextInput
          testID="server-name"
          style={[styles.input, form.errors.name && styles.inputError]}
          value={form.name}
          onChangeText={form.setName}
          placeholder="Off Grid AI Desktop"
          placeholderTextColor={theme.colors.textMuted}
        />
        {form.errors.name ? (
          <Text style={styles.errorText}>{form.errors.name}</Text>
        ) : null}

        <Text style={styles.label}>Address</Text>
        <TextInput
          testID="server-endpoint"
          style={[styles.input, form.errors.endpoint && styles.inputError]}
          value={form.endpoint}
          onChangeText={form.setEndpoint}
          placeholder={PRIVATE_LAN_ENDPOINT_EXAMPLE}
          placeholderTextColor={theme.colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        {form.errors.endpoint ? (
          <Text style={styles.errorText}>{form.errors.endpoint}</Text>
        ) : null}
        {cloud ? (
          <Text style={styles.helperText} testID="server-cloud-line">
            {t('Your prompts, images and audio go to {0}.', cloud.name)}
          </Text>
        ) : form.isPublicNetwork && form.trusted ? (
          <Text style={styles.helperText} testID="server-trusted-line">
            Trusted connection. Requests go to {form.host} as you set it up.
          </Text>
        ) : form.isPublicNetwork ? (
          <View style={styles.warningContainer}>
            <Icon name="alert-triangle" size={13} color={theme.colors.error} />
            <Text style={styles.warningText}>
              This server is on the public internet. Your prompts, images, and
              audio leave this phone and go to whoever runs it.
            </Text>
          </View>
        ) : (
          <Text style={styles.helperText}>
            A server on your network keeps requests between your devices.
          </Text>
        )}
        {form.isPublicNetwork && form.host && !cloud ? (
          <View style={styles.trustRow}>
            <View style={styles.trustWords}>
              <Text style={styles.trustTitle}>I trust this connection</Text>
              <Text style={styles.trustLine}>
                For your own VPN or server. Counts for {form.host} only.
              </Text>
            </View>
            <AppSwitch
              testID="server-trust"
              accessibilityLabel="I trust this connection"
              value={form.trusted}
              onValueChange={form.setTrusted}
            />
          </View>
        ) : null}

        <Text style={styles.label}>
          {needsKey || cloud ? 'API key' : 'API key (optional)'}
        </Text>
        {boost ? (
          <View style={styles.boostKeyRow}>
            <Text
              style={[styles.helperText, styles.boostKeyLine]}
              testID="server-boost-key"
            >
              {boostOffline
                ? 'You are offline. Connect to get a key.'
                : 'Paste the key from your Boost account.'}
            </Text>
            <TouchableOpacity
              onPress={() => {
                // A retry starts clean: the offline line comes back only if this one fails too.
                setBoostOffline(false);
                openBoost();
              }}
              accessibilityRole="link"
              testID="server-boost-get-key"
            >
              <Text style={styles.boostKeyLink}>Get a key</Text>
            </TouchableOpacity>
          </View>
        ) : cloud ? (
          <View style={styles.boostKeyRow}>
            <Text style={[styles.helperText, styles.boostKeyLine]}>
              {t('Paste the key from your {0} account.', cloud.name)}
            </Text>
            <TouchableOpacity
              onPress={() => { Linking.openURL(cloud.keyPage).catch(() => undefined); }}
              accessibilityRole="link"
              testID="server-cloud-get-key"
            >
              <Text style={styles.boostKeyLink}>Get a key</Text>
            </TouchableOpacity>
          </View>
        ) : needsKey ? (
          <Text style={styles.helperText} testID="server-needs-key">
            This computer asks for a key. Copy one from Off Grid AI Desktop,
            Gateway, API keys.
          </Text>
        ) : null}
        <View style={styles.apiKeyContainer}>
          <TextInput
            testID="server-api-key"
            ref={apiKeyInput}
            style={[styles.input, styles.apiKeyInput]}
            value={form.apiKey}
            onChangeText={form.setApiKey}
            placeholder="sk-..."
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showApiKey}
          />
          <TouchableOpacity
            style={styles.apiKeyToggle}
            onPress={() => setShowApiKey(value => !value)}
            accessibilityRole="button"
            accessibilityLabel={showApiKey ? 'Hide API key' : 'Show API key'}
          >
            <Icon
              name={showApiKey ? 'eye-off' : 'eye'}
              size={18}
              color={theme.colors.textMuted}
            />
          </TouchableOpacity>
        </View>
        <Text style={styles.helperText}>
          {Platform.OS === 'ios'
            ? 'The key stays in Keychain on this phone.'
            : 'The key stays in Android Keystore on this phone.'}
        </Text>

        <Text style={styles.sectionHeader}>Remote media</Text>
        <Text style={styles.helperText}>
          Add only the models this server provides. Empty fields keep that work
          on this phone.
        </Text>
        <RemoteModelField
          label="Text model"
          value={form.textModelId}
          options={form.discoveredModels}
          capabilitiesOf={option =>
            textModelCapabilities(form.discoveredModels, option.id)
          }
          onChange={form.setTextModelId}
          placeholder="llama3.2"
          testID="server-text-model"
          loading={form.isTesting}
          allowManualEntry={form.modelManagement !== 'offgrid-desktop-v1'}
        />
        <RemoteModelField
          label="Image model"
          value={form.imageModelId}
          options={form.modelCatalog.image ?? []}
          onChange={form.setImageModelId}
          placeholder="gpt-image-1"
          testID="server-image-model"
          loading={form.isTesting}
          allowManualEntry={form.modelManagement !== 'offgrid-desktop-v1'}
        />
        {form.modelManagement === 'offgrid-desktop-v1' && (
          <RemoteModelField
            label="Video model"
            value={form.videoModelId}
            options={form.modelCatalog.video ?? []}
            onChange={form.setVideoModelId}
            placeholder="Select an OGAD video model"
            testID="server-video-model"
            loading={form.isTesting}
            allowManualEntry={false}
          />
        )}
        <RemoteModelField
          label="Transcription model"
          value={form.transcriptionModelId}
          options={form.modelCatalog.transcription ?? []}
          onChange={form.setTranscriptionModelId}
          placeholder="whisper-1"
          testID="server-transcription-model"
          loading={form.isTesting}
          allowManualEntry={form.modelManagement !== 'offgrid-desktop-v1'}
        />
        <RemoteModelField
          label="Voice model"
          value={form.voiceModelId}
          options={form.modelCatalog.voice ?? []}
          onChange={form.setVoiceModelId}
          placeholder="gpt-4o-mini-tts"
          testID="server-voice-model"
          loading={form.isTesting}
          allowManualEntry={form.modelManagement !== 'offgrid-desktop-v1'}
        />

        <Text style={styles.label}>Notes (optional)</Text>
        <TextInput
          style={[styles.input, styles.notesInput]}
          value={form.notes}
          onChangeText={form.setNotes}
          placeholder="What this server is for"
          placeholderTextColor={theme.colors.textMuted}
          multiline
        />

        {form.testResult ? (
          <View style={styles.statusContainer}>
            <View
              style={[
                styles.statusDot,
                form.testResult.success
                  ? styles.statusDotSuccess
                  : styles.statusDotError,
              ]}
            />
            <Text style={styles.statusText}>{form.testResult.message}</Text>
          </View>
        ) : null}

        <View style={styles.buttonRow}>
          <Button
            title={form.isTesting ? 'Testing' : 'Test connection'}
            variant="secondary"
            onPress={form.handleTestConnection}
            disabled={form.isTesting}
            style={styles.buttonHalf}
            testID="test-connection"
          />
          <Button
            variant="hero"
            title={server ? 'Update server' : 'Add server'}
            onPress={form.handleSave}
            disabled={!form.testResult?.success}
            style={styles.buttonHalf}
            testID="save-server"
          />
        </View>
        {server ? (
          <Button
            title="Remove server"
            variant="ghost"
            onPress={confirmRemove}
            testID="remove-server"
          />
        ) : null}
      </ScrollView>
      <CustomAlert {...form.alertState} onClose={form.dismissAlert} />
      <CustomAlert
        {...removeAlert}
        onClose={() => setRemoveAlert(initialAlertState)}
      />
    </AliveScreen>
  );
};
