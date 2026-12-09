/**
 * Remote Server Helpers
 *
 * Pure async helpers for testing server connections and fetching model lists.
 * Extracted from remoteServerStore to keep the store file under the line limit.
 */

import {
  RemoteServer,
  RemoteModel,
  RemoteMediaModelIds,
  RemoteModelCatalog,
  RemoteModelCategory,
  ServerTestResult,
} from '../types';
import { testEndpoint, detectServerType } from '../services/httpClient';
import logger from '../utils/logger';
import {
  fetchModelCapabilities,
  isGenerativeModel,
  RemoteAuthenticationError,
} from './remoteModelCapabilities';
import {
  detectVisionCapability,
  detectToolCallingCapability,
} from '../utils/remoteCapabilityDetect';
import {
  REMOTE_FETCH_REDIRECT_POLICY,
  remoteAuthorizationHeaders,
} from '../services/remoteTransportPolicy';
import { readOffGridDesktopModelState } from '../services/offGridDesktopModels';
import { displayModelName } from '../utils/displayModelName';
import {
  currentMiniMaxTextModels,
  isMiniMaxEndpoint,
  MINIMAX_MODELS,
  MINIMAX_OPENROUTER_MODELS,
  requiresMiniMaxAdaptiveThinking,
} from '../services/providers/minimax';

/** Timeout for model discovery fetches (non-critical, background operation) */
const DISCOVERY_FETCH_TIMEOUT_MS = 5000;

function trimTrailingSlashes(value: string): string {
  let result = value;
  while (result.endsWith('/')) result = result.slice(0, -1);
  return result;
}

async function fetchForDiscovery(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    DISCOVERY_FETCH_TIMEOUT_MS,
  );
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: REMOTE_FETCH_REDIRECT_POLICY,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

const gatewayCategory = (kind: unknown): RemoteModelCategory | null => {
  if (kind === 'chat' || kind === 'vision') return 'text';
  if (kind === 'video') return 'video';
  if (kind === 'image') return 'image';
  if (kind === 'transcription') return 'transcription';
  if (kind === 'speech') return 'voice';
  return null;
};

function modelCategories(
  model: {
    kind?: unknown;
    architecture?: { input_modalities?: unknown; output_modalities?: unknown };
  },
  isOpenRouter = false,
): RemoteModelCategory[] {
  // Computer Use specialists (a grounder, a decider) are never chat or media models.
  if (
    model.kind === 'grounding_specialist' ||
    model.kind === 'decision_specialist'
  )
    return [];
  const declared = gatewayCategory(model.kind);
  if (declared) return [declared];
  const outputs = Array.isArray(model.architecture?.output_modalities)
    ? model.architecture.output_modalities
    : [];
  if (outputs.includes('decisions')) return [];
  const inputs = Array.isArray(model.architecture?.input_modalities)
    ? model.architecture.input_modalities
    : [];
  if (outputs.includes('video')) return ['video'];
  if (outputs.includes('image')) return ['image'];
  if (outputs.includes('transcription')) return ['transcription'];
  if (outputs.includes('speech')) return ['voice'];
  if (isOpenRouter) return outputs.includes('text') ? ['text'] : [];
  if (outputs.includes('audio')) return ['voice'];
  if (inputs.includes('audio') && outputs.includes('text'))
    return ['transcription'];
  return outputs.includes('text') ? ['text'] : [];
}

/** True when a /v1/models entry says what it takes (input modalities or supported parameters). */
function declaresAllCapabilities(model: {
  architecture?: { input_modalities?: string[] };
  supported_parameters?: string[];
}): boolean {
  return (
    Array.isArray(model.architecture?.input_modalities) &&
    Array.isArray(model.supported_parameters)
  );
}

/** Only the capabilities a model's own fields declare; an explicit empty list still means "no". */
function declaredCapabilities(model: {
  architecture?: { input_modalities?: string[] };
  supported_parameters?: string[];
}): { supportsVision?: boolean; supportsToolCalling?: boolean } {
  return {
    ...(Array.isArray(model.architecture?.input_modalities)
      ? {
          supportsVision: model.architecture.input_modalities.includes('image'),
        }
      : {}),
    ...(Array.isArray(model.supported_parameters)
      ? { supportsToolCalling: model.supported_parameters.includes('tools') }
      : {}),
  };
}

function declaredCapability(
  capabilities: unknown,
  capability: 'vision' | 'tools',
): boolean | undefined {
  if (!Array.isArray(capabilities)) return undefined;
  return capabilities.includes(capability);
}

async function fetchGatewayModelCatalog(
  server: RemoteServer,
): Promise<RemoteModelCatalog> {
  const url = trimTrailingSlashes(server.endpoint);
  const isOpenRouter = new URL(url).hostname === 'openrouter.ai';
  const headers: Record<string, string> = { Accept: 'application/json' };
  Object.assign(
    headers,
    remoteAuthorizationHeaders(server.endpoint, server.apiKey),
  );

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    DISCOVERY_FETCH_TIMEOUT_MS,
  );
  try {
    const modelListUrl = `${url}${url.endsWith('/v1') ? '' : '/v1'}/models${
      isOpenRouter
        ? '?output_modalities=text,image,video,transcription,speech'
        : ''
    }`;
    const response = await fetch(modelListUrl, {
      headers,
      signal: controller.signal,
      redirect: REMOTE_FETCH_REDIRECT_POLICY,
    });
    if (!response.ok) return {};
    const payload = await response.json();
    if (!Array.isArray(payload?.data)) return {};

    const result: RemoteModelCatalog = {};
    for (const model of payload.data as Array<{
      id?: unknown;
      name?: unknown;
      kind?: unknown;
      architecture?: {
        input_modalities?: unknown;
        output_modalities?: unknown;
      };
    }>) {
      if (typeof model.id !== 'string') continue;
      for (const category of modelCategories(model, isOpenRouter)) {
        const options = result[category] ?? [];
        options.push({
          id: model.id,
          name:
            typeof model.name === 'string' && model.name.trim()
              ? displayModelName(model.name)
              : displayModelName(model.id),
        });
        result[category] = options;
      }
    }
    if (result.text) result.text = currentMiniMaxTextModels(url, result.text);
    return result;
  } catch {
    return {};
  } finally {
    clearTimeout(timeoutId);
  }
}

function defaultModelIds(catalog: RemoteModelCatalog): RemoteMediaModelIds {
  return Object.fromEntries(
    Object.entries(catalog)
      .filter(([, models]) => models?.[0])
      .map(([category, models]) => [category, models![0].id]),
  ) as RemoteMediaModelIds;
}

/**
 * The Off Grid AI Desktop gateway tags every /v1/models entry with a modality
 * `kind` (chat | vision | image | speech | transcription). Only chat/vision are
 * text models that belong in the chat model picker — image, speech (TTS) and
 * transcription (STT) models must not be listed as text. Servers that don't send
 * `kind` (Ollama, LM Studio) fall back to the name-based generative filter.
 */
function isTextModel(model: {
  id?: string;
  name?: string;
  kind?: unknown;
  architecture?: { output_modalities?: unknown };
}): boolean {
  const kind = typeof model.kind === 'string' ? model.kind : null;
  if (kind) return kind === 'chat' || kind === 'vision';
  const outputs = model.architecture?.output_modalities;
  if (Array.isArray(outputs))
    return (
      outputs.includes('text') &&
      !outputs.includes('image') &&
      !outputs.includes('audio')
    );
  return isGenerativeModel(model.id ?? model.name ?? '');
}

// Lives in utils so services can use it without importing this store module (import cycle).
export { displayModelName };

export async function testServerConnection(
  server: RemoteServer,
): Promise<ServerTestResult> {
  try {
    const testResult = await testEndpoint(
      server.endpoint,
      10000,
      server.apiKey,
    );

    if (!testResult.success) {
      return {
        success: false,
        error: testResult.error,
        latency: testResult.latency,
      };
    }

    const desktopState = await readOffGridDesktopModelState(server);
    if (desktopState) {
      return {
        success: true,
        latency: testResult.latency,
        models: desktopState.textModels,
        mediaModels: desktopState.active,
        modelCatalog: desktopState.catalog,
        modelManagement: 'offgrid-desktop-v1',
        serverInfo: { name: 'off-grid-desktop' },
      };
    }
    if (server.modelManagement === 'offgrid-desktop-v1') {
      return {
        success: false,
        error: 'Desktop model state could not be read.',
        latency: testResult.latency,
      };
    }

    // Generic OpenAI-compatible servers keep their /v1/models discovery path.
    const [models, modelCatalog] = await Promise.all([
      fetchModelsFromServer(server),
      fetchGatewayModelCatalog(server),
    ]);

    // Detect server type
    const serverType = await detectServerType(
      server.endpoint,
      5000,
      server.apiKey,
    );

    return {
      success: true,
      latency: testResult.latency,
      models,
      mediaModels: defaultModelIds(modelCatalog),
      modelCatalog,
      serverInfo: {
        name: serverType?.type,
        version: serverType?.version,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

export async function testEndpointAndGetModels(
  endpoint: string,
  apiKey?: string,
): Promise<ServerTestResult> {
  try {
    const testResult = await testEndpoint(endpoint, 10000, apiKey);

    if (!testResult.success) {
      return {
        success: false,
        error: testResult.error,
        latency: testResult.latency,
      };
    }

    // Try to discover models with a temporary server config
    const tempServer: RemoteServer = {
      id: 'temp',
      name: 'temp',
      endpoint,
      providerType: 'openai-compatible',
      createdAt: new Date().toISOString(),
      apiKey,
    };
    const desktopState = await readOffGridDesktopModelState(tempServer);
    if (desktopState) {
      return {
        success: true,
        latency: testResult.latency,
        models: desktopState.textModels,
        mediaModels: desktopState.active,
        modelCatalog: desktopState.catalog,
        modelManagement: 'offgrid-desktop-v1',
        serverInfo: { name: 'off-grid-desktop' },
      };
    }

    // Generic OpenAI-compatible servers keep their /v1/models discovery path.
    const [models, modelCatalog] = await Promise.all([
      fetchModelsFromServer(tempServer),
      fetchGatewayModelCatalog(tempServer),
    ]);
    const serverType = await detectServerType(endpoint, 5000, apiKey);

    return {
      success: true,
      latency: testResult.latency,
      models,
      mediaModels: defaultModelIds(modelCatalog),
      modelCatalog,
      serverInfo: {
        name: serverType?.type,
        version: serverType?.version,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Ollama-shaped models ({ name, details }) as RemoteModels, each probed for its capabilities with the
 * server's key. Shared by the /v1/models and /api/tags paths, which list models the same way but
 * filter them differently before calling this.
 */
async function mapOllamaModels(
  models: Array<{ name: string; details?: Record<string, unknown> }>,
  probeBase: string,
  server: RemoteServer,
): Promise<RemoteModel[]> {
  const nameDetect = {
    vision: detectVisionCapability,
    toolCalling: detectToolCallingCapability,
  };
  const modelInfos = await Promise.all(
    models.map(model =>
      fetchModelCapabilities(probeBase, model.name, nameDetect, server.apiKey),
    ),
  );
  return models.map((model, i) => ({
    id: model.name,
    name: displayModelName(model.name),
    serverId: server.id,
    capabilities: {
      supportsVision: modelInfos[i].supportsVision,
      supportsToolCalling:
        modelInfos[i].supportsToolCalling ??
        detectToolCallingCapability(model.name),
      supportsThinking: modelInfos[i].supportsThinking ?? false,
      thinkingLevelsOnly: modelInfos[i].thinkingLevelsOnly,
      acceptsThinkingKwarg: modelInfos[i].acceptsThinkingKwarg ?? false,
      maxContextLength: modelInfos[i].contextLength,
    },
    details: model.details,
    lastUpdated: new Date().toISOString(),
  }));
}

export async function fetchModelsFromServer(
  server: RemoteServer,
  selectedModelId?: string,
): Promise<RemoteModel[]> {
  const url = trimTrailingSlashes(server.endpoint);
  const isOpenRouter = new URL(url).hostname === 'openrouter.ai';
  // Capability probes (/props, /api/show, /api/v1/models) live beside /v1, not under it, so an
  // address saved with a /v1 suffix probes from the base it was given. A proxy prefix stays.
  const probeBase = url.endsWith('/v1') ? url.slice(0, -'/v1'.length) : url;

  // Headers for authentication
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  Object.assign(
    headers,
    remoteAuthorizationHeaders(server.endpoint, server.apiKey),
  );

  // Try OpenAI-compatible endpoint first
  try {
    const response = await fetchForDiscovery(
      `${url}${url.endsWith('/v1') ? '' : '/v1'}/models`,
      {
        method: 'GET',
        headers,
      },
    );

    // A refused key is an authentication failure, not "this server has no models".
    if (response.status === 401 || response.status === 403) {
      throw new RemoteAuthenticationError(response.status);
    }
    if (response.ok) {
      const data = await response.json();

      const nameDetect = {
        vision: detectVisionCapability,
        toolCalling: detectToolCallingCapability,
      };

      // OpenAI format: { object: "list", data: [{ id, object, owned_by, ... }] }
      if (
        (data?.object === 'list' || isOpenRouter) &&
        Array.isArray(data.data)
      ) {
        const generativeModels = currentMiniMaxTextModels(
          url,
          data.data.filter((model: { id: string; kind?: unknown }) => isTextModel(model)),
          server.mediaModels?.text,
          selectedModelId,
        );
        const modelInfos = await Promise.all(
          generativeModels.map(
            (model: {
              id: string;
              context_length?: number;
              architecture?: { input_modalities?: string[] };
              supported_parameters?: string[];
              reasoning?: { mandatory?: boolean };
            }) =>
              // A server that declares what each model takes (OpenRouter's fields, which other
              // gateways copy) is believed for what it declares; anything it leaves out is probed,
              // so a gateway that lists only input modalities still gets its tools found.
              isMiniMaxEndpoint(url) && MINIMAX_MODELS.some(preset => preset.id === model.id)
                ? {
                    contextLength: 1_000_000,
                    supportsVision: true,
                    supportsToolCalling: true,
                    supportsThinking: true,
                    thinkingLevelsOnly: requiresMiniMaxAdaptiveThinking(model.id),
                    acceptsThinkingKwarg: false,
                  }
                : isOpenRouter || declaresAllCapabilities(model)
                ? {
                    contextLength: model.context_length ?? 4096,
                    supportsVision:
                      model.architecture?.input_modalities?.includes(
                        'image',
                      ) === true,
                    supportsToolCalling:
                      model.supported_parameters?.includes('tools') === true,
                    supportsThinking: !!model.reasoning ||
                      (isOpenRouter && MINIMAX_OPENROUTER_MODELS.some(id => id === model.id)),
                    thinkingLevelsOnly: (isOpenRouter && requiresMiniMaxAdaptiveThinking(model.id)) ||
                      model.reasoning?.mandatory === true,
                    acceptsThinkingKwarg: isOpenRouter && MINIMAX_OPENROUTER_MODELS.some(id => id === model.id)
                      ? false
                      : undefined,
                  }
                : fetchModelCapabilities(
                    probeBase,
                    model.id,
                    nameDetect,
                    server.apiKey,
                  ).then(probed => ({
                    ...probed,
                    ...declaredCapabilities(model),
                  })),
          ),
        );
        return generativeModels.map(
          (
            model: {
              id: string;
              name?: string;
              kind?: unknown;
              owned_by?: string;
              max_context_length?: number;
              capabilities?: unknown;
            },
            i: number,
          ) => ({
            id: model.id,
            name: displayModelName(model.name?.trim() || model.id),
            serverId: server.id,
            capabilities: {
              // The gateway declares each model's kind authoritatively; trust kind:'vision'
              // for vision support. The name/probe-based fallback (modelInfos) can't detect a
              // gateway vision model whose id doesn't match the name heuristics, which dropped
              // the attached image client-side (the model then behaved text-only).
              supportsVision:
                model.kind === 'vision' ||
                (declaredCapability(model.capabilities, 'vision') ??
                  modelInfos[i].supportsVision),
              supportsToolCalling:
                declaredCapability(model.capabilities, 'tools') ??
                modelInfos[i].supportsToolCalling ??
                detectToolCallingCapability(model.id),
              supportsThinking: modelInfos[i].supportsThinking ?? false,
              thinkingLevelsOnly: modelInfos[i].thinkingLevelsOnly,
              acceptsThinkingKwarg: modelInfos[i].acceptsThinkingKwarg ?? false,
              maxContextLength: modelInfos[i].contextLength,
            },
            lastUpdated: new Date().toISOString(),
          }),
        );
      }

      // Ollama format via /v1/models: { models: [{ name, ... }] }
      if (Array.isArray(data.models)) {
        const generativeModels = data.models.filter(
          (model: { name: string; kind?: unknown }) => isTextModel(model),
        );
        return await mapOllamaModels(generativeModels, probeBase, server);
      }
    }
  } catch (error) {
    // A refusal is a failed discovery, so the saved model list stays in place instead of being
    // replaced by whatever /api/tags returns.
    if (error instanceof RemoteAuthenticationError) throw error;
    logger.warn('[RemoteServer] Failed to fetch from /v1/models:', error);
  }

  // Try Ollama-specific endpoint (use origin to avoid double-path if endpoint has a prefix)
  try {
    const ollamaUrl = `${new URL(url).origin}/api/tags`;
    const response = await fetchForDiscovery(ollamaUrl, {
      method: 'GET',
      headers,
    });

    if (response.status === 401 || response.status === 403) {
      throw new RemoteAuthenticationError(response.status);
    }
    if (response.ok) {
      const data = await response.json();

      if (Array.isArray(data.models)) {
        const generativeModels = data.models.filter((model: { name: string }) =>
          isGenerativeModel(model.name),
        );
        return await mapOllamaModels(generativeModels, probeBase, server);
      }
    }
  } catch (error) {
    if (error instanceof RemoteAuthenticationError) throw error;
    logger.warn('[RemoteServer] Failed to fetch from /api/tags:', error);
  }

  // No models found
  return [];
}
