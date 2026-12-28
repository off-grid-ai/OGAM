import { videoModelDisplayName } from '../utils/modelHelpers';
import type {
  RemoteModelCategory,
  RemoteModelOption,
  RemoteServer,
} from '../types';
import { displayModelName } from '../stores/remoteServerHelpers';

export interface RemoteServerModelOption extends RemoteModelOption {
  serverId: string;
  serverName: string;
}

/** A server's name for a list. Two computers with one name each add their address, so you can tell them apart. */
export function serverLabel(server: RemoteServer, all: readonly RemoteServer[]): string {
  if (!all.some(other => other.id !== server.id && other.name === server.name)) return server.name;
  const address = server.endpoint.replace(/^\w+:\/\//, '').split(/[:/]/)[0];
  return `${server.name} (${address})`;
}

function configuredOption(
  server: RemoteServer,
  category: RemoteModelCategory,
): RemoteModelOption[] {
  const selectedId = server.mediaModels?.[category]?.trim();
  if (!selectedId) return [];
  return [{ id: selectedId, name: displayModelName(selectedId) }];
}

/**
 * Project the server-reported catalogue into picker rows. A manually configured
 * model remains selectable when the server does not publish model kinds. Video
 * rows come from any server that reports video models (a paired Desktop,
 * OpenRouter, an OpenAI-shaped server): the remote video client speaks each.
 */
export function remoteServerModelOptions(
  servers: RemoteServer[],
  category: RemoteModelCategory,
): RemoteServerModelOption[] {
  return servers
    .flatMap(server => {
      const reported = server.modelCatalog?.[category] ?? [];
      const options =
        reported.length > 0 ? reported : configuredOption(server, category);
      return options.map(option => ({
        ...option,
        name: category === 'video'
          ? videoModelDisplayName(option.id, option.name)
          : option.name,
        serverId: server.id,
        serverName: serverLabel(server, servers),
      }));
    });
}

export function selectedRemoteModelName(
  server: RemoteServer | null | undefined,
  category: RemoteModelCategory,
): string | null {
  const selectedId = server?.mediaModels?.[category]?.trim();
  if (!server || !selectedId) return null;
  const name =
    server.modelCatalog?.[category]?.find(model => model.id === selectedId)
      ?.name ?? displayModelName(selectedId);
  return category === 'video' ? videoModelDisplayName(selectedId, name) : name;
}
