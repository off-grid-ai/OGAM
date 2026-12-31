import { useState, useCallback, useEffect } from 'react';
import { cloudModelServer } from '@offgrid/models';
import { remoteServerManager } from '../../services/remoteServerManager';
import { useRemoteServerStore } from '../../stores';
import {
  RemoteServer,
  RemoteModel,
  RemoteMediaModelIds,
  RemoteModelCatalog,
  ServerTestResult,
} from '../../types';
import { isPrivateNetworkEndpoint } from '../../services/httpClient';
import { endpointHost, isTrustedServer } from '../../services/remoteTransportPolicy';
import { AlertState, initialAlertState, showAlert } from '../CustomAlert';
import { flowStarted, flowStep } from '../../services/analytics/analytics';

interface FormOptions {
  server?: RemoteServer;
  /** A new server starts filled in from this (Boost: everything but the person's key). */
  preset?: { name: string; endpoint: string };
  visible: boolean;
  onSave?: (server: RemoteServer) => void;
  onClose: () => void;
}

interface ModelIdSetters {
  text: React.Dispatch<React.SetStateAction<string>>;
  video: React.Dispatch<React.SetStateAction<string>>;
  image: React.Dispatch<React.SetStateAction<string>>;
  transcription: React.Dispatch<React.SetStateAction<string>>;
  voice: React.Dispatch<React.SetStateAction<string>>;
}

function applyDiscoveredModelIds(
  result: ServerTestResult,
  setters: ModelIdSetters,
): void {
  if (result.modelManagement === 'offgrid-desktop-v1') {
    setters.text(result.mediaModels?.text ?? '');
    setters.image(result.mediaModels?.image ?? '');
    setters.video(result.mediaModels?.video ?? '');
    setters.transcription(result.mediaModels?.transcription ?? '');
    setters.voice(result.mediaModels?.voice ?? '');
    return;
  }
  setters.text(
    current =>
      current || result.mediaModels?.text || result.models?.[0]?.id || '',
  );
  setters.image(current => current || result.mediaModels?.image || '');
  setters.transcription(
    current => current || result.mediaModels?.transcription || '',
  );
  setters.voice(current => current || result.mediaModels?.voice || '');
}

// eslint-disable-next-line max-lines-per-function
export function useRemoteServerForm({
  server,
  preset,
  visible,
  onSave,
  onClose,
}: FormOptions) {
  const [name, setName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [notes, setNotes] = useState('');
  /** The host the person vouched for in this form. Another address is not covered by it. */
  const [trustedHost, setTrustedHost] = useState<string | undefined>();
  const [textModelId, setTextModelId] = useState('');
  const [imageModelId, setImageModelId] = useState('');
  const [videoModelId, setVideoModelId] = useState('');
  const [transcriptionModelId, setTranscriptionModelId] = useState('');
  const [voiceModelId, setVoiceModelId] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<RemoteModel[]>([]);
  const [modelCatalog, setModelCatalog] = useState<RemoteModelCatalog>({});
  const [modelManagement, setModelManagement] = useState<
    RemoteServer['modelManagement']
  >(server?.modelManagement);
  const [confirmedMediaModels, setConfirmedMediaModels] =
    useState<RemoteMediaModelIds>(server?.mediaModels ?? {});
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  // Initialize form when editing existing server
  useEffect(() => {
    let cancelled = false;
    if (server) {
      setName(server.name);
      setEndpoint(server.endpoint);
      setTrustedHost(isTrustedServer(server) ? server.trustedHost : undefined);
      setNotes(server.notes || '');
      setTextModelId(server.mediaModels?.text || '');
      setImageModelId(server.mediaModels?.image || '');
      setVideoModelId(server.mediaModels?.video || '');
      setTranscriptionModelId(server.mediaModels?.transcription || '');
      setVoiceModelId(server.mediaModels?.voice || '');
      // Load existing API key from keychain so user can see it's set
      remoteServerManager
        .getApiKey(server.id)
        .then(key => {
        if (!cancelled) setApiKey(key || '');
        })
        .catch(() => {
          if (!cancelled) setApiKey('');
        });
    } else {
      // Reset form for new server. The flow starts only when the editor opens, not when it hides.
      if (visible) flowStarted('remote_server', 'opened');
      setName(preset?.name ?? '');
      setEndpoint(preset?.endpoint ?? '');
      setTrustedHost(undefined);
      setApiKey('');
      setNotes('');
      setTextModelId('');
      setImageModelId('');
      setVideoModelId('');
      setTranscriptionModelId('');
      setVoiceModelId('');
    }
    setErrors({});
    setTestResult(null);
    setDiscoveredModels([]);
    setModelCatalog(server?.modelCatalog ?? {});
    setModelManagement(server?.modelManagement);
    setConfirmedMediaModels(server?.mediaModels ?? {});
    return () => {
      cancelled = true;
    };
  }, [server, preset, visible]);

  const host = endpointHost(endpoint);
  const trusted = !!host && trustedHost === host;

  const validateForm = useCallback((): boolean => {
    const newErrors: Record<string, string> = {};
    if (!name.trim()) {
      newErrors.name = 'Server name is required';
    }
    if (endpoint.trim()) {
      try {
        // Validate URL format by parsing it - constructor throws on invalid URLs
        new URL(endpoint); // eslint-disable-line no-new
      } catch {
        newErrors.endpoint = 'Invalid URL format';
      }
    } else {
      newErrors.endpoint = 'Endpoint URL is required';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [name, endpoint]);

  // Editing a field clears its error, so a fixed field never keeps saying it is missing.
  const editName = useCallback((value: string) => {
    setName(value);
    setErrors(({ name: _cleared, ...rest }) => rest);
  }, []);
  const editEndpoint = useCallback((value: string) => {
    setEndpoint(value);
    setErrors(({ endpoint: _cleared, ...rest }) => rest);
  }, []);

  const applySuccessfulConnection = useCallback((result: ServerTestResult) => {
    // A model can be in both lists, and in more than one kind: it counts once.
    const modelCount = new Set(
      [result.models, ...Object.values(result.modelCatalog ?? {})].flatMap(models => (models ?? []).map(model => model.id)),
    ).size;
    setTestResult({
      success: true,
      message: `Connected (${result.latency}ms)${
        modelCount > 0
          ? `\n${modelCount} model${modelCount === 1 ? '' : 's'} available`
          : '\nIt lists no models. Load a model on that computer, then test again.'
      }`,
    });
    setDiscoveredModels(result.models ?? []);
    setModelCatalog(result.modelCatalog ?? {});
    setModelManagement(result.modelManagement);
    setConfirmedMediaModels(result.mediaModels ?? {});
    applyDiscoveredModelIds(result, {
      text: setTextModelId,
      image: setImageModelId,
      video: setVideoModelId,
      transcription: setTranscriptionModelId,
      voice: setVoiceModelId,
    });
  }, []);

  // A saved Desktop server can predate the managed-model contract. Refresh it
  // when the editor opens so the user sees canonical installed choices without
  // having to delete, recreate, or manually retest the server first.
  useEffect(() => {
    if (!server || !visible) return;
    let cancelled = false;
    setIsTesting(true);
    (async () => {
      try {
        const storedApiKey = await remoteServerManager.getApiKey(server.id);
        const result = await remoteServerManager.testConnectionByEndpoint(
          server.endpoint,
          storedApiKey || undefined,
        );
        if (!cancelled && result.success) applySuccessfulConnection(result);
      } finally {
        if (!cancelled) setIsTesting(false);
      }
    })().catch(() => {
      if (!cancelled) setIsTesting(false);
    });
    return () => { cancelled = true; };
  }, [applySuccessfulConnection, server, visible]);

  const handleTestConnection = useCallback(async () => {
    if (!validateForm()) return;
    flowStep('remote_server', 'address_entered');
    setIsTesting(true);
    setTestResult(null);
    setDiscoveredModels([]);
    setModelCatalog({});
    setModelManagement(undefined);
    setConfirmedMediaModels({});
    try {
      const result = await remoteServerManager.testConnectionByEndpoint(
        endpoint,
        apiKey || undefined,
        { trusted },
      );
      if (result.success) {
        applySuccessfulConnection(result);
      } else {
        const triedUrl = `${endpoint.replace(/\/+$/, '')}/v1/models`;
        setTestResult({
          success: false,
          message: `${result.error || 'Connection failed'}\nTried: ${triedUrl}`,
        });
      }
    } catch (error) {
      setTestResult({
        success: false,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setIsTesting(false);
    }
  }, [endpoint, apiKey, trusted, applySuccessfulConnection, validateForm]);

  const saveServer = useCallback(async () => {
    try {
      const mediaModels = {
        ...(textModelId.trim() ? { text: textModelId.trim() } : {}),
        ...(imageModelId.trim() ? { image: imageModelId.trim() } : {}),
        ...(videoModelId.trim() ? { video: videoModelId.trim() } : {}),
        ...(transcriptionModelId.trim()
          ? { transcription: transcriptionModelId.trim() }
          : {}),
        ...(voiceModelId.trim() ? { voice: voiceModelId.trim() } : {}),
      };
      const desktopManaged = modelManagement === 'offgrid-desktop-v1';
      const activateDesktopSelections = async (
        serverId: string,
        current: RemoteMediaModelIds,
      ) => {
        if (!desktopManaged) return;
        if (mediaModels.text && mediaModels.text !== current.text) {
          await remoteServerManager.setActiveRemoteTextModel(
            serverId,
            mediaModels.text,
          );
        }
        for (const category of [
          'image',
          'video',
          'transcription',
          'voice',
        ] as const) {
          const modelId = mediaModels[category];
          if (modelId && modelId !== current[category]) {
            await remoteServerManager.setActiveRemoteMediaModel(
              serverId,
              category,
              modelId,
            );
          }
        }
      };
      if (server) {
        await remoteServerManager.updateServer(server.id, {
          name,
          endpoint,
          trustedHost: trusted ? trustedHost : undefined,
          notes,
          apiKey,
          mediaModels: desktopManaged ? server.mediaModels : mediaModels,
          modelCatalog,
          modelManagement,
        });
        if (discoveredModels.length > 0) {
          useRemoteServerStore
            .getState()
            .setDiscoveredModels(
              server.id,
              discoveredModels.map(model => ({ ...model, serverId: server.id })),
            );
        }
        await activateDesktopSelections(server.id, server.mediaModels ?? {});
        if (
          !desktopManaged &&
          textModelId.trim() &&
          useRemoteServerStore.getState().activeServerId === server.id
        ) {
          await remoteServerManager.setActiveRemoteTextModel(
            server.id,
            textModelId.trim(),
          );
        }
        // Check the edited server before closing, as an added one is, so the list shows its new
        // status (a new key or address) instead of the one from before the edit.
        await remoteServerManager
          .testConnection(server.id)
          .catch(() => undefined);
        onSave?.(server);
      } else {
        const newServer = await remoteServerManager.addServer({
          name,
          endpoint,
          trustedHost: trusted ? trustedHost : undefined,
          providerType: 'openai-compatible',
          notes: notes || undefined,
          apiKey: apiKey || undefined,
          mediaModels: desktopManaged ? confirmedMediaModels : mediaModels,
          modelCatalog,
          modelManagement,
        });
        if (discoveredModels.length > 0) {
          useRemoteServerStore
            .getState()
            .setDiscoveredModels(
              newServer.id,
              discoveredModels.map(model => ({
                ...model,
                serverId: newServer.id,
              })),
            );
        }
        await activateDesktopSelections(
          newServer.id,
          desktopManaged ? confirmedMediaModels : {},
        );
        // Probe before closing so no network work outlives this editor session.
        await remoteServerManager
          .testConnection(newServer.id)
          .catch(() => undefined);
        onSave?.(newServer);
      }
      onClose();
    } catch (error) {
      setAlertState(
        showAlert(
          'Error',
          error instanceof Error ? error.message : 'Failed to save server',
        ),
      );
    }
  }, [
    server,
    name,
    endpoint,
    trusted,
    trustedHost,
    apiKey,
    notes,
    textModelId,
    imageModelId,
    videoModelId,
    transcriptionModelId,
    voiceModelId,
    modelCatalog,
    modelManagement,
    confirmedMediaModels,
    discoveredModels,
    onSave,
    onClose,
  ]);

  const handleSave = useCallback(async () => {
    if (!validateForm()) return;
    // Warn if connecting to public internet. A cloud service picked by name says it on the form.
    if (endpoint && !trusted && !cloudModelServer(endpoint) && !isPrivateNetworkEndpoint(endpoint)) {
      setAlertState(
        showAlert(
          'Public Network Warning',
          'This endpoint appears to be on the public internet. Your data will be sent to a remote server. Continue?',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Continue', onPress: () => saveServer() },
          ],
        ),
      );
    } else {
      saveServer();
    }
  }, [validateForm, endpoint, trusted, saveServer]);

  const setTrusted = useCallback((on: boolean) => {
    if (!on || !host) {
      setTrustedHost(undefined);
      return;
    }
    if (endpoint.trim().toLowerCase().startsWith('https:')) {
      setTrustedHost(host);
      return;
    }
    // Without https nothing but the VPN hides this traffic, so it is said once, where it is chosen.
    setAlertState(
      showAlert(
        'Trust this connection?',
        `This address has no https. Your prompts, files and key travel to ${host} in plain form unless your VPN protects them.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'I trust it', onPress: () => setTrustedHost(host) },
        ],
      ),
    );
  }, [host, endpoint]);


  return {
    name,
    setName: editName,
    endpoint,
    setEndpoint: editEndpoint,
    apiKey,
    setApiKey,
    notes,
    setNotes,
    textModelId,
    setTextModelId,
    imageModelId,
    videoModelId,
    setImageModelId,
    setVideoModelId,
    transcriptionModelId,
    setTranscriptionModelId,
    voiceModelId,
    setVoiceModelId,
    errors,
    isTesting,
    testResult,
    discoveredModels,
    modelCatalog,
    modelManagement,
    handleTestConnection,
    handleSave,
    isPublicNetwork: !!(endpoint && !isPrivateNetworkEndpoint(endpoint)),
    host,
    trusted,
    setTrusted,
    alertState,
    dismissAlert: () => setAlertState(initialAlertState),
  };
}
