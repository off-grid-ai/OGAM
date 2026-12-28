import type { RemoteServer } from '../../types';
import { serverLabel } from '../remoteModelSelection';
import type { EmbeddingModelCandidate } from './embeddingModel';

/** A search model one of your servers offers: vectors come from it, nothing is downloaded. */
export interface ServerSearchModel {
  id: string;
  name: string;
  serverId: string;
  serverName: string;
  remote: { serverId: string; model: string };
}

/** Every search model your servers offer, in server order. One list for every picker. */
export function serverSearchModels(servers: readonly RemoteServer[]): ServerSearchModel[] {
  return servers.flatMap(server =>
    (server.modelCatalog?.embedding ?? []).map(option => ({
      id: `remote:${server.id}:${option.id}`,
      name: option.name || option.id,
      serverId: server.id,
      serverName: serverLabel(server, servers),
      remote: { serverId: server.id, model: option.id },
    })),
  );
}

/** What the model changer installs for a server's search model: no file, the server does the work. */
export function serverSearchCandidate(model: ServerSearchModel): EmbeddingModelCandidate {
  return { id: model.id, name: model.name, size: 0, downloadUrl: '', remote: model.remote };
}
