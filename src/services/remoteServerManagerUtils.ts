/**
 * Remote Server Manager — utilities extracted to keep remoteServerManager.ts under 350 lines.
 * Keychain helpers, capability detectors, provider creation, and long methods.
 */
import * as Keychain from 'react-native-keychain';
import type { RemoteModel, RemoteServer } from '../types';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import {
  createOpenAIProvider,
  OpenAICompatibleProvider,
} from './providers/openAICompatibleProvider';
import { providerRegistry } from './providers/registry';
import { capabilitiesUnknown, probeLmStudioThinking } from '../stores/remoteModelCapabilities';
import logger from '../utils/logger';
import { remoteAuthorizationHeaders } from './remoteTransportPolicy';
import { activateOffGridDesktopModel } from './offGridDesktopModels';

const KEYCHAIN_SERVICE = 'ai.offgridmobile.servers';

// ---------------------------------------------------------------------------
// Keychain helpers
// ---------------------------------------------------------------------------

export async function storeApiKeyImpl(
  serverId: string,
  apiKey: string,
): Promise<void> {
  try {
    await Keychain.setGenericPassword(`server_${serverId}`, apiKey, {
      service: `${KEYCHAIN_SERVICE}.${serverId}`,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
    });
    logger.log('[RemoteServerManager] API key stored for server:', serverId);
  } catch (error) {
    logger.error('[RemoteServerManager] Failed to store API key:', error);
    throw error;
  }
}

export async function getApiKeyImpl(serverId: string): Promise<string | null> {
  try {
    const credentials = await Keychain.getGenericPassword({
      service: `${KEYCHAIN_SERVICE}.${serverId}`,
    });
    return credentials ? credentials.password : null;
  } catch (error) {
    logger.error('[RemoteServerManager] Failed to get API key:', error);
    throw error;
  }
}

export async function removeApiKeyImpl(serverId: string): Promise<void> {
  try {
    await Keychain.resetGenericPassword({
      service: `${KEYCHAIN_SERVICE}.${serverId}`,
    });
    logger.log('[RemoteServerManager] API key removed for server:', serverId);
  } catch (error) {
    logger.error('[RemoteServerManager] Failed to remove API key:', error);
  }
}

// ---------------------------------------------------------------------------
// Capability detectors (pure)
// ---------------------------------------------------------------------------

// The pure capability detectors live in utils/remoteCapabilityDetect so the store layer can import
// them without depending on this (store-touching) service — that was a cycle. Re-exported here.
export {
  detectVisionCapability,
  detectToolCallingCapability,
} from '../utils/remoteCapabilityDetect';

// ---------------------------------------------------------------------------
// Provider creation
// ---------------------------------------------------------------------------

export async function createProviderForServerImpl(
  server: RemoteServer,
): Promise<void> {
  const apiKey = await getApiKeyImpl(server.id);
  logger.log(
    '[RemoteServerManager] createProvider:',
    server.name,
    '| endpoint:',
    server.endpoint,
    '| hasApiKey:',
    !!apiKey,
  );
  const authorization = remoteAuthorizationHeaders(server.endpoint, apiKey);
  const provider = createOpenAIProvider(server.id, server.endpoint, {
    apiKey: authorization.Authorization?.replace(/^Bearer /, ''),
  });
  providerRegistry.registerProvider(server.id, provider);
}

// ---------------------------------------------------------------------------
// Active model setters
// ---------------------------------------------------------------------------

async function learnChosenModelThinking(
  server: RemoteServer,
  modelId: string,
  provider: OpenAICompatibleProvider,
): Promise<void> {
  const base = server.endpoint.replace(/\/+$/, '').replace(/\/v1$/, '');
  const supportsThinking = await probeLmStudioThinking(
    base,
    modelId,
    (await getApiKeyImpl(server.id)) ?? undefined,
  );
  if (supportsThinking === undefined) return;
  const store = useRemoteServerStore.getState();
  store.setDiscoveredModels(
    server.id,
    (store.discoveredModels[server.id] ?? []).map(model =>
      model.id === modelId
        ? { ...model, capabilities: { ...model.capabilities, supportsThinking } }
        : model,
    ),
  );
  // Another model may have been chosen while this one was loading.
  if (provider.getLoadedModelId() === modelId) provider.updateCapabilities({ supportsThinking });
}

/** What the chosen model can do, as its server said it. */
function applyCapabilities(provider: OpenAICompatibleProvider, { capabilities }: RemoteModel): void {
  provider.updateCapabilities({
    supportsVision: capabilities.supportsVision,
    supportsToolCalling: capabilities.supportsToolCalling,
    supportsThinking: capabilities.supportsThinking === true,
    thinkingLevelsOnly: capabilities.thinkingLevelsOnly,
    acceptsThinkingKwarg: capabilities.acceptsThinkingKwarg,
  });
}

/**
 * Back to the chat model the person chose on a server, after another one stood in for it. All of it is on this phone,
 * so the next question names their model. The server is asked nothing.
 */
export async function keepRemoteTextModelImpl(serverId: string, modelId: string): Promise<void> {
  const store = useRemoteServerStore.getState();
  const server = store.getServerById(serverId);
  if (!server) return;
  store.updateServer(serverId, { mediaModels: { ...server.mediaModels, text: modelId } });
  store.setActiveRemoteTextModelId(modelId);
  store.setActiveServerId(serverId);
  const provider = providerRegistry.getProvider(serverId);
  await provider?.loadModel(modelId);
  const model = store.getModelById(serverId, modelId);
  if (model && provider instanceof OpenAICompatibleProvider) applyCapabilities(provider, model);
  providerRegistry.setActiveProvider(serverId);
}

export async function setActiveRemoteTextModelImpl(
  serverId: string,
  modelId: string,
  signal?: AbortSignal,
): Promise<void> {
  const store = useRemoteServerStore.getState();
  logger.log('[RemoteServerManager] setActiveRemoteTextModel called:', {
    serverId,
    modelId,
  });

  const configuredServer = store.getServerById(serverId);
  if (!configuredServer) throw new Error(`Server not found: ${serverId}`);
  const desktopManaged =
    configuredServer.modelManagement === 'offgrid-desktop-v1';
  const confirmedState =
    desktopManaged
      ? await activateOffGridDesktopModel(
          {
            ...configuredServer,
            apiKey: (await getApiKeyImpl(serverId)) ?? undefined,
          },
          'text',
          modelId,
          signal,
        )
      : null;
  const confirmedModels = confirmedState?.active ?? {
    ...configuredServer.mediaModels,
    text: modelId,
  };
  if (!desktopManaged) {
    // Generic servers keep the existing publish-first behavior. New-chat local
    // preparation uses these IDs to avoid starting the prior local model.
    store.setActiveRemoteTextModelId(modelId);
    store.setActiveServerId(serverId);
    if (configuredServer.mediaModels?.text !== modelId) {
      store.updateServer(serverId, { mediaModels: confirmedModels });
    }
  }

  let provider = providerRegistry.getProvider(serverId);
  if (!provider) {
    logger.log(
      '[RemoteServerManager] Creating provider for server:',
      serverId,
      configuredServer.endpoint,
    );
    await createProviderForServerImpl(configuredServer);
    provider = providerRegistry.getProvider(serverId);
  }

  if (provider) {
    logger.log('[RemoteServerManager] Loading model on provider:', modelId);
    await provider.loadModel(modelId);
    // Activation already fetched Desktop's confirmed live inventory. Use that
    // very response, not the stale pre-selection picker entry, for both UI and
    // provider capabilities before the next turn's tool preflight runs.
    if (confirmedState) store.setDiscoveredModels(serverId, confirmedState.textModels);
    // Apply the discovered capabilities. A record that says the model can do NOTHING is the shape a
    // failed probe leaves behind, and it is stored exactly like a real answer - so the thinking
    // toggle stayed hidden and the kwarg was never sent, for the life of the install, because of one
    // timeout at discovery. Ask again before believing a no.
    let discoveredModel = store.getModelById(serverId, modelId);
    if (!discoveredModel || capabilitiesUnknown(discoveredModel.capabilities)) {
      logger.log(
        '[RemoteServerManager] Capabilities unknown for',
        modelId,
        '— re-discovering',
      );
      try {
        await store.discoverModels(serverId, (await getApiKeyImpl(serverId)) ?? undefined);
        discoveredModel = store.getModelById(serverId, modelId);
      } catch (e) {
        logger.warn(
          '[RemoteServerManager] Re-discovery failed, using what we have:',
          e,
        );
      }
    }
    if (discoveredModel && provider instanceof OpenAICompatibleProvider) {
      applyCapabilities(provider, discoveredModel);
      logger.log(
        '[RemoteServerManager] Applied discovered capabilities for',
        modelId,
        '— supportsVision:',
        discoveredModel.capabilities.supportsVision,
        'supportsToolCalling:',
        discoveredModel.capabilities.supportsToolCalling,
        'supportsThinking:',
        discoveredModel.capabilities.supportsThinking,
        'acceptsThinkingKwarg:',
        discoveredModel.capabilities.acceptsThinkingKwarg,
      );
      // LM Studio (the server that takes the switch and does not say who thinks): ask the chosen model, and
      // only that one, since asking loads it. Not awaited: loading can take a while, and choosing must not.
      const { supportsThinking, acceptsThinkingKwarg } = discoveredModel.capabilities;
      if (supportsThinking === undefined && acceptsThinkingKwarg) {
        learnChosenModelThinking(configuredServer, modelId, provider).catch(error =>
          logger.warn('[RemoteServerManager] Could not ask the model about thinking:', error),
        );
      }
    }
    providerRegistry.setActiveProvider(serverId);
    logger.log(
      '[RemoteServerManager] Provider ready:',
      await provider.isReady(),
    );
  } else {
    logger.warn(
      '[RemoteServerManager] Could not create provider for server:',
      serverId,
    );
    if (desktopManaged) {
      throw new Error('The Desktop model provider could not be prepared.');
    }
  }

  // Commit Mobile state only after Desktop has confirmed activation and the
  // provider is ready. A failed activation leaves the prior selection intact.
  if (desktopManaged) {
    store.updateServer(serverId, { mediaModels: confirmedModels });
    store.setActiveRemoteTextModelId(modelId);
    store.setActiveServerId(serverId);
  }

  logger.log(
    '[RemoteServerManager] Active remote text model set:',
    serverId,
    modelId,
  );
}

// ---------------------------------------------------------------------------
// Bulk initialization
// ---------------------------------------------------------------------------

export async function initializeProvidersImpl(
  getServers: () => RemoteServer[],
): Promise<void> {
  const servers = getServers();
  const store = useRemoteServerStore.getState();
  logger.log(
    '[RemoteServerManager] Initializing providers for',
    servers.length,
    'servers',
  );

  for (const server of servers) {
    try {
      // One-time migration from builds that wrote the key into AsyncStorage. Move it into Keychain,
      // then rewrite the public server record without the credential.
      if (server.apiKey) {
        await storeApiKeyImpl(server.id, server.apiKey);
        store.updateServer(server.id, { apiKey: undefined });
      }
      await createProviderForServerImpl(server);
      // Re-discover models on startup to refresh capability data from the server
      // (persisted data may be stale if models were added/removed while offline)
      try {
        // Read after the migration above, so a key that just moved into Keychain is used.
        const apiKey = (await getApiKeyImpl(server.id)) ?? undefined;
        const models = await store.discoverModels(server.id, apiKey);
        logger.log(
          '[RemoteServerManager] Discovered',
          models.length,
          'models for',
          server.name,
        );
      } catch (discoverError) {
        logger.warn(
          '[RemoteServerManager] Failed to discover models for',
          server.name,
          discoverError,
        );
      }
    } catch (error) {
      logger.error(
        '[RemoteServerManager] Failed to initialize provider for',
        server.name,
        error,
      );
    }
  }

  // Restore active remote model selection if persisted.
  // Re-read from the store to detect if the user already made a different
  // selection while we were fetching models in the background.
  const currentStore = useRemoteServerStore.getState();
  const activeServerId = currentStore.activeServerId;
  const activeRemoteTextModelId = currentStore.activeRemoteTextModelId;

  if (activeServerId && activeRemoteTextModelId) {
    logger.log(
      '[RemoteServerManager] Restoring active remote model:',
      activeRemoteTextModelId,
      'on server:',
      activeServerId,
    );
    try {
      await setActiveRemoteTextModelImpl(
        activeServerId,
        activeRemoteTextModelId,
      );
      logger.log(
        '[RemoteServerManager] Successfully restored remote model selection',
      );
    } catch (error) {
      logger.error(
        '[RemoteServerManager] Failed to restore remote model selection:',
        error,
      );
    }
  }
}
