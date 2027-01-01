import { useMemo } from 'react';
import { thinkingSupportOf, type ThinkingSupport } from '@offgrid/models';
import { useAppStore, useRemoteServerStore } from '../stores';
import { activeTextCapabilities } from '../services/engines';
import { isLiteRTModel, type DownloadedModel, type RemoteModel } from '../types';
import { useActiveTextModel } from './useActiveTextModel';
import { useModelHeader } from './useModelHeader';

const OLLAMA_PORT = ':11434';

/**
 * How the active text model takes thinking, from what the app already knows about it (engine
 * capabilities and the remote server's discovered capabilities), never from its name. The levels it
 * offers come from the shared rule (@offgrid/models thinkingSupportOf / thinkingEffortsFor).
 *
 * - local llama.rn: a switch plus a token cap (thinking_budget_tokens) -> budget
 * - LiteRT: a switch only
 * - OpenRouter: a token cap -> budget; Ollama: low / medium / high -> effort
 * - other servers: a switch (chat_template_kwargs.enable_thinking)
 */
export function useThinkingSupport(): { support: ThinkingSupport; modelName: string; keepsAnswerRoom: boolean } {
  const active = useActiveTextModel();
  const servers = useRemoteServerStore(s => s.servers);
  const isLoadingModel = useAppStore(s => s.isLoadingModel);
  const loadedTextModelId = useAppStore(s => s.loadedTextModelId);

  const header = useModelHeader(active.isRemote ? null : active.model as DownloadedModel | null);
  const support = useMemo<ThinkingSupport>(() => {
    if (!active.model) return { kind: 'none' };
    if (active.isRemote) {
      const remote = active.model as RemoteModel;
      if (!remote.capabilities?.supportsThinking) return { kind: 'none' };
      const endpoint = servers.find(server => server.id === remote.serverId)?.endpoint ?? '';
      const mandatory = remote.capabilities.thinkingLevelsOnly === true;
      if (/^https?:\/\/openrouter\.ai(\/|$)/.test(endpoint)) {
        return thinkingSupportOf('openrouter', { tokenBudget: true, mandatory });
      }
      if (endpoint.includes(OLLAMA_PORT)) {
        return thinkingSupportOf('ollama', { tokenBudget: false, mandatory });
      }
      return thinkingSupportOf('enable-thinking', { tokenBudget: false, mandatory });
    }
    const local = active.model as DownloadedModel;
    if (!activeTextCapabilities({ isRemote: false, model: local }).thinking) return { kind: 'none' };
    return thinkingSupportOf('enable-thinking', { tokenBudget: !isLiteRTModel(local) });
    // header, isLoadingModel, loadedTextModelId: the file says it thinks once read, the engine once loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.model, active.isRemote, servers, header, isLoadingModel, loadedTextModelId]);

  // This phone's own engine ends thinking before the reply runs out; a server decides that for itself.
  const keepsAnswerRoom = !active.isRemote && support.kind === 'budget';
  return { support, modelName: active.modelName || 'This model', keepsAnswerRoom };
}
