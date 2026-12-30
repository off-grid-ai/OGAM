import { APP_CONFIG } from '../constants';
import { useAppStore } from '../stores/appStore';
import { useRemoteServerStore } from '../stores/remoteServerStore';
import { llmService } from './llm';

/**
 * The context window the configured text model has, in tokens, without LiteRT (engines.ts adds what a
 * loaded LiteRT model holds): for a remote server, what that server reports for the active model
 * (LM Studio, Ollama, llama-server); otherwise llama.cpp's setting. A remote model that reports nothing
 * falls back to the context setting, as before.
 */
export function configuredContextTokens(): number {
  const remote = useRemoteServerStore.getState();
  if (remote.activeServerId) {
    return (
      remote.getActiveRemoteTextModel()?.capabilities.maxContextLength ||
      useAppStore.getState().settings.contextLength ||
      APP_CONFIG.maxContextLength
    );
  }
  return (
    llmService.getPerformanceSettings().contextLength ||
    APP_CONFIG.maxContextLength
  );
}

/** Is the active text model on a server that has not said how much it can hold? */
export function remoteContextUnknown(): boolean {
  const remote = useRemoteServerStore.getState();
  return !!remote.activeServerId && !remote.getActiveRemoteTextModel()?.capabilities.maxContextLength;
}

/** How a server names its limit when a chat does not fit: OpenAI and vLLM, llama.cpp, LM Studio. */
const STATED_LIMIT =
  /(?:maximum context length (?:is|of)|available context size \(|context length of only)\s*(\d+)/i;

/**
 * Keep the size a server named when it refused a chat for being too long, so the next chat is fitted to it
 * before it is sent. Returns that size.
 */
export function learnRemoteContextLimit(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const limit = Number(STATED_LIMIT.exec(message)?.[1]) || undefined;
  const store = useRemoteServerStore.getState();
  const model = store.activeServerId ? store.getActiveRemoteTextModel() : null;
  if (!limit || !model) return undefined;
  store.setDiscoveredModels(
    model.serverId,
    (store.discoveredModels[model.serverId] ?? []).map(candidate =>
      candidate.id === model.id
        ? { ...candidate, capabilities: { ...candidate.capabilities, maxContextLength: limit } }
        : candidate,
    ),
  );
  return limit;
}
