/**
 * Remote Server Manager
 *
 * Manages remote LLM server connections, including:
 * - CRUD operations for server configurations
 * - Secure API key storage using React Native Keychain
 * - Provider creation and management
 */

import {
  RemoteServer,
  RemoteModel,
  RemoteModelCategory,
  ServerTestResult,
} from '../types';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { useAppStore } from '../stores/appStore';
import { OpenAICompatibleProvider } from './providers/openAICompatibleProvider';
import { providerRegistry } from './providers/registry';
import { withTrustedEndpoint } from './remoteTransportPolicy';
import {
  discoverLANServers,
  type DiscoveredServer,
  type DiscoveryOptions,
} from './networkDiscovery';
import { shouldAutoDiscoverRemoteModels } from '../utils/remoteAutoDiscovery';
import logger from '../utils/logger';
import {
  storeApiKeyImpl,
  getApiKeyImpl,
  removeApiKeyImpl,
  createProviderForServerImpl,
  setActiveRemoteTextModelImpl,
  keepRemoteTextModelImpl,
  initializeProvidersImpl,
} from './remoteServerManagerUtils';
import { remoteAuthorizationHeaders } from './remoteTransportPolicy';
import {
  activateOffGridDesktopModel,
  readOffGridDesktopDownload,
  readOffGridDesktopRoom,
  startOffGridDesktopDownload,
  type OffGridDesktopDownload,
  type OffGridDesktopRoom,
} from './offGridDesktopModels';
import { featureUsed, flowFinished, flowStep } from './analytics/analytics';

/** Normalize an endpoint for identity comparison (lowercase, no trailing slashes). */
const trimSlash = (url: string): string => {
  let s = url.toLowerCase();
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
};

/** A Desktop model switch the person stopped. Their selection stays as it was. */
export class ModelSwitchStopped extends Error {
  constructor() {
    super('Model switch stopped');
    this.name = 'ModelSwitchStopped';
  }
}

class RemoteServerManager {
  /** Desktop model switches still loading. Desktop takes as long as the model needs, so Stop is the way out. */
  private readonly modelSwitches = new Set<AbortController>();
  /** The one of them that puts the person's chat model back. Their next pick is newer, so it ends this one. */
  private switchBack: AbortController | null = null;

  /** Run one Desktop model switch that `stopModelSwitch` can stop, whatever Desktop does. */
  private async switching<T>(work: (signal: AbortSignal) => Promise<T>, controller = new AbortController()): Promise<T> {
    this.modelSwitches.add(controller);
    try {
      return await work(controller.signal);
    } catch (error) {
      throw controller.signal.aborted ? new ModelSwitchStopped() : error;
    } finally {
      this.modelSwitches.delete(controller);
    }
  }

  /** Stop every Desktop model switch still loading. Nothing is selected; the request to Desktop is closed. */
  stopModelSwitch(): void {
    for (const controller of this.modelSwitches) controller.abort();
  }

  /**
   * Add a new remote server
   */
  async addServer(
    config: Omit<RemoteServer, 'id' | 'createdAt'> & { apiKey?: string },
    stableId?: string,
  ): Promise<RemoteServer> {
    const store = useRemoteServerStore.getState();

    // Deduplicate: the same computer (by its Sync id), or the same endpoint, is the server already saved
    const normalizedEndpoint = trimSlash(config.endpoint);
    const existing =
      (config.computerId
        ? store.servers.find(s => s.computerId === config.computerId)
        : undefined) ??
      store.servers.find(s => trimSlash(s.endpoint) === normalizedEndpoint);
    if (existing) {
      logger.log('[RemoteServerManager] Server already exists:', existing.name);
      return existing;
    }

    // Credentials belong only in Keychain. Never put them in the persisted Zustand server record.
    const { apiKey, ...publicConfig } = config;
    const id = store.addServer(publicConfig, stableId);
    if (apiKey) {
      await this.storeApiKey(id, apiKey);
    }

    const server = store.getServerById(id);
    if (!server) throw new Error('Failed to create server');
    flowStep('remote_server', 'connected');
    flowFinished('remote_server', 'done');

    await createProviderForServerImpl(server);
    logger.log('[RemoteServerManager] Added server:', server.name);
    return server;
  }

  /**
   * Update a server configuration
   */
  async updateServer(
    id: string,
    updates: Partial<Omit<RemoteServer, 'id' | 'createdAt'>>,
  ): Promise<void> {
    const store = useRemoteServerStore.getState();
    const existingServer = store.getServerById(id);

    if (!existingServer) throw new Error(`Server not found: ${id}`);

    if (updates.apiKey !== undefined) {
      if (updates.apiKey) {
        await this.storeApiKey(id, updates.apiKey);
      } else {
        await this.removeApiKey(id);
      }
    }

    const { apiKey: _, ...storeUpdates } = updates;
    store.updateServer(id, storeUpdates);

    const provider = providerRegistry.getProvider(id);
    if (provider && 'updateConfig' in provider) {
      const apiKey = await this.getApiKey(id);
      const endpoint = updates.endpoint || existingServer.endpoint;
      const authorization = remoteAuthorizationHeaders(endpoint, apiKey);
      (provider as OpenAICompatibleProvider).updateConfig({
        endpoint,
        apiKey: authorization.Authorization?.replace(/^Bearer /, ''),
      });
    }

    logger.log('[RemoteServerManager] Updated server:', id);
  }

  /**
   * Remove a server
   */
  async removeServer(id: string): Promise<void> {
    providerRegistry.unregisterProvider(id);
    await this.removeApiKey(id);
    useRemoteServerStore.getState().removeServer(id);
    logger.log('[RemoteServerManager] Removed server:', id);
  }

  /** Get all servers (without API keys) */
  getServers(): RemoteServer[] {
    return useRemoteServerStore.getState().servers;
  }

  /** Get a server by ID */
  getServer(id: string): RemoteServer | null {
    return useRemoteServerStore.getState().getServerById(id);
  }

  /** Get server with API key (for provider) */
  async getServerWithApiKey(
    id: string,
  ): Promise<(RemoteServer & { apiKey?: string }) | null> {
    const server = this.getServer(id);
    if (!server) return null;
    const apiKey = await this.getApiKey(id);
    return { ...server, apiKey: apiKey || undefined };
  }

  /**
   * Test server connection
   */
  async testConnection(
    id: string,
  ): Promise<{ success: boolean; error?: string; models?: RemoteModel[] }> {
    const store = useRemoteServerStore.getState();
    let apiKey: string | null;
    try {
      apiKey = await this.getApiKey(id);
    } catch (error) {
      // The check could not run, so an earlier "Connected" must not stay on screen.
      store.updateServerHealth(id, false);
      throw error;
    }
    return store.testConnection(id, apiKey || undefined);
  }

  /** Test connection to a server by endpoint (before adding) */
  async testConnectionByEndpoint(
    endpoint: string,
    apiKey?: string,
    { trusted = false }: { trusted?: boolean } = {},
  ): Promise<ServerTestResult> {
    const test = () => useRemoteServerStore
      .getState()
      .testConnectionByEndpoint(endpoint, apiKey);
    const result = await (trusted ? withTrustedEndpoint(endpoint, test) : test());
    if (result.success) flowStep('remote_server', 'tested');
    return result;
  }

  /**
   * Discover models from a server
   */
  async discoverModels(id: string): Promise<RemoteModel[]> {
    const store = useRemoteServerStore.getState();
    const server = store.getServerById(id);
    if (!server) throw new Error(`Server not found: ${id}`);

    const apiKey = await this.getApiKey(id);
    return store.discoverModels(id, apiKey || undefined);
  }

  /**
   * Set the active server (null for local)
   */
  setActiveServer(id: string | null): void {
    useRemoteServerStore.getState().setActiveServerId(id);
    providerRegistry.setActiveProvider(id ?? 'local');
    logger.log('[RemoteServerManager] Active server set to:', id || 'local');
  }

  /** Set the active remote text model */
  async setActiveRemoteTextModel(
    serverId: string,
    modelId: string,
  ): Promise<void> {
    featureUsed('remote_server');
    this.switchBack?.abort();
    return this.switching(signal => setActiveRemoteTextModelImpl(serverId, modelId, signal));
  }

  /** Set the active remote vision/image model */
  async setActiveRemoteImageModel(
    serverId: string,
    modelId: string,
  ): Promise<void> {
    // One write path for every server. Image generation reads the server's mediaModels.image; the
    // older path for other servers wrote only the picker's id, and set the server's chat model to the
    // image model, so a pick never reached generation and remote chat asked an image model for text.
    return this.setActiveRemoteMediaModel(serverId, 'image', modelId);
  }

  /** Select one remote model for image, transcription, or voice work. */
  async setActiveRemoteMediaModel(
    serverId: string,
    category: Exclude<RemoteModelCategory, 'text'>,
    modelId: string,
  ): Promise<void> {
    const store = useRemoteServerStore.getState();
    const server = store.getServerById(serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);
    const confirmedState =
      server.modelManagement === 'offgrid-desktop-v1'
        ? await this.switching(async signal =>
            activateOffGridDesktopModel(
              {
                ...server,
                apiKey: (await this.getApiKey(serverId)) ?? undefined,
              },
              category,
              modelId,
              signal,
            ),
          )
        : null;
    const confirmedModels = confirmedState?.active ?? {
      ...server.mediaModels,
      [category]: modelId,
    };
    store.updateServer(serverId, {
      mediaModels: confirmedModels,
      // Desktop's installed list as it stands now: a model just downloaded there is in it.
      ...(confirmedState ? { modelCatalog: confirmedState.catalog } : {}),
    });
    store.setActiveRemoteMediaServerId(category, serverId);
    if (category === 'image') store.setActiveRemoteImageModelId(modelId);
    logger.log('[RemoteServerManager] Active remote media model set:', {
      serverId,
      category,
      modelId,
    });
  }

  /**
   * Clear active remote model (switch back to local)
   */
  clearActiveRemoteModel(): void {
    const store = useRemoteServerStore.getState();
    store.setActiveServerId(null);
    store.setActiveRemoteTextModelId(null);
    store.setActiveRemoteImageModelId(null);
    store.setActiveRemoteMediaServerId('video', null);
    store.setActiveRemoteMediaServerId('image', null);
    store.setActiveRemoteMediaServerId('transcription', null);
    store.setActiveRemoteMediaServerId('voice', null);
    providerRegistry.setActiveProvider('local');
    logger.log('[RemoteServerManager] Cleared active remote model');
  }

  /**
   * Back to the chat model the person chose on a server, after other ones stood in for it. Here it is theirs again at
   * once. `switched`: that server was asked to use another model, so a computer is asked for theirs again, on its own
   * time: loading takes as long as it takes, the reply is done, and a question that comes first names its model itself.
   */
  async keepRemoteTextModel(serverId: string, modelId: string, switched: boolean): Promise<void> {
    await keepRemoteTextModelImpl(serverId, modelId);
    const server = useRemoteServerStore.getState().getServerById(serverId);
    if (!switched || server?.modelManagement !== 'offgrid-desktop-v1') return;
    this.switchBack?.abort();
    this.switchBack = new AbortController();
    this.switching(async signal => {
      const apiKey = (await this.getApiKey(serverId)) ?? undefined;
      return activateOffGridDesktopModel({ ...server, apiKey }, 'text', modelId, signal);
    }, this.switchBack).catch(error => logger.warn('[RemoteServerManager] The chosen model could not be asked for again:', error));
  }

  clearActiveRemoteTextModel(): void {
    const store = useRemoteServerStore.getState();
    store.setActiveServerId(null);
    store.setActiveRemoteTextModelId(null);
    providerRegistry.setActiveProvider('local');
  }

  clearActiveRemoteMediaModel(
    category: Exclude<RemoteModelCategory, 'text'>,
  ): void {
    const store = useRemoteServerStore.getState();
    store.setActiveRemoteMediaServerId(category, null);
    if (category === 'image') store.setActiveRemoteImageModelId(null);
  }

  /** Get the active server */
  getActiveServer(): RemoteServer | null {
    return useRemoteServerStore.getState().getActiveServer();
  }

  /**
   * Initialize providers for all stored servers.
   * Also re-discovers models for each server to repopulate discoveredModels.
   * Restores active remote model selection if persisted.
   */
  async initializeProviders(): Promise<void> {
    return initializeProvidersImpl(() => this.getServers());
  }

  /**
   * Scan the LAN and report endpoints not already saved. A matching port does not prove server
   * identity, so a scan must never move a saved server or its credentials to a new host.
   */
  async scanAndReconcile(options: DiscoveryOptions = {}): Promise<{
    moved: string[];
    found: DiscoveredServer[];
  }> {
    let discovered: DiscoveredServer[];
    const saved = useRemoteServerStore.getState().servers;
    const savedEndpoints = new Set(saved.map(server => trimSlash(server.endpoint)));
    const savedComputers = new Set(
      saved.flatMap(server => (server.computerId ? [server.computerId] : [])),
    );
    // A computer already saved at another address is not new: one row per computer.
    const isNew = (server: DiscoveredServer): boolean =>
      !savedEndpoints.has(trimSlash(server.endpoint)) &&
      !(server.computerId && savedComputers.has(server.computerId));
    try {
      discovered = await discoverLANServers(undefined, {
        ...options,
        onFound: server => {
          if (isNew(server)) options.onFound?.(server);
        },
      });
    } catch (error) {
      logger.warn(
        '[RemoteServerManager] LAN scan failed:',
        (error as Error).message,
      );
      return { moved: [], found: [] };
    }
    return {
      moved: [],
      found: discovered.filter(isNew),
    };
  }

  /**
   * Recover the active remote connection after a network change. Cheap-first: if there is an active
   * server and it is still reachable at its known endpoint, do nothing. Only when it is unreachable
   * (or the user has enabled auto-discovery) do we scan the LAN to find where it moved and reconnect.
   * This keeps LAN scanning off unless the user is actually relying on a remote server, and makes the
   * "connected" state honest again after the peer's IP changes.
   */
  async recoverActiveConnection(): Promise<void> {
    const activeId = useRemoteServerStore.getState().activeServerId;
    const autoDiscover = shouldAutoDiscoverRemoteModels(
      useAppStore.getState().settings,
    );

    if (activeId) {
      const result = await this.testConnection(activeId).catch(() => ({
        success: false,
      }));
      if (result.success && !autoDiscover) {
        logger.log(
          '[RemoteServerManager] Active server still reachable; no rescan needed',
        );
        return;
      }
      logger.log(
        result.success
          ? '[RemoteServerManager] Active server reachable; scanning because auto-discovery is enabled'
          : '[RemoteServerManager] Active server unreachable; rescanning to recover',
      );
    }

    const allowScan = autoDiscover || !!activeId;
    if (!allowScan) return;

    const { moved, found } = await this.scanAndReconcile();
    logger.log(
      `[RemoteServerManager] Recovery scan complete: ${moved.length} moved, ${found.length} new`,
    );
  }

  /**
   * Clear all servers
   */
  async clearAllServers(): Promise<void> {
    for (const server of this.getServers()) {
      await this.removeApiKey(server.id);
    }
    providerRegistry.clear();
    useRemoteServerStore.getState().clearAllServers();
  }

  // -------------------------------------------------------------------------
  // Keychain wrappers — public so tests + updateServer can call them
  // -------------------------------------------------------------------------

  async storeApiKey(serverId: string, apiKey: string): Promise<void> {
    return storeApiKeyImpl(serverId, apiKey);
  }

  /** Download a catalog model on an Off Grid AI Desktop, through its gateway. */
  async startDesktopDownload(serverId: string, modelId: string, signal?: AbortSignal): Promise<void> {
    await startOffGridDesktopDownload(await this.desktopServer(serverId), modelId, signal);
  }

  /** How a download on an Off Grid AI Desktop is going. */
  async readDesktopDownload(serverId: string, modelId: string, signal?: AbortSignal): Promise<OffGridDesktopDownload> {
    return readOffGridDesktopDownload(await this.desktopServer(serverId), modelId, signal);
  }

  /** The Desktop's memory and installed models. */
  async readDesktopRoom(serverId: string, signal?: AbortSignal): Promise<OffGridDesktopRoom> {
    return readOffGridDesktopRoom(await this.desktopServer(serverId), signal);
  }

  private async desktopServer(serverId: string): Promise<RemoteServer> {
    const server = useRemoteServerStore.getState().getServerById(serverId);
    if (server?.modelManagement !== 'offgrid-desktop-v1') throw new Error('Connect Off Grid AI Desktop first.');
    return { ...server, apiKey: (await this.getApiKey(serverId)) ?? undefined };
  }

  async getApiKey(serverId: string): Promise<string | null> {
    return getApiKeyImpl(serverId);
  }

  private async removeApiKey(serverId: string): Promise<void> {
    return removeApiKeyImpl(serverId);
  }
}

/** Singleton instance */
export const remoteServerManager = new RemoteServerManager();
