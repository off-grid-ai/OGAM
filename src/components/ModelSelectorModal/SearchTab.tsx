import React, { useSyncExternalStore } from 'react';
import { Text } from 'react-native';
import { ModelCard } from '../ModelCard';
import { useTheme } from '../../theme';
import { embeddingModelChanger } from '../../services/documents/embeddingModel';
import { activeEmbeddingModel } from '../../services/documents/store';
import { useSearchModelsForPhone } from '../../services/documents/searchModels';
import { serverSearchCandidate, serverSearchModels } from '../../services/documents/serverSearchModels';
import { useRemoteServerStore } from '../../stores';
import { RemoteModelServerGroup } from '../models/RemoteModelServerGroup';

const BUILT_IN = 'MiniLM (built-in)';

function currentModel() {
  try {
    return activeEmbeddingModel();
  } catch {
    return null;
  }
}

/** The search model for documents: built-in, one of the recommended downloads, or one your servers offer. */
export function SearchTab({ onSelect }: { onSelect: () => void }) {
  const { colors } = useTheme();
  const change = useSyncExternalStore(embeddingModelChanger.subscribe, embeddingModelChanger.getChange);
  const active = currentModel();
  const recommended = useSearchModelsForPhone();
  const servers = useRemoteServerStore(s => s.servers);
  const serverModels = serverSearchModels(servers);
  const byServer = [...new Set(serverModels.map(model => model.serverId))].map(serverId =>
    serverModels.filter(model => model.serverId === serverId),
  );
  const choose = (candidate: Parameters<typeof embeddingModelChanger.install>[0]) => {
    embeddingModelChanger.install(candidate).catch(() => undefined);
    onSelect();
  };
  const others =
    active && !recommended.some(model => model.id === active.id) && !serverModels.some(model => model.id === active.id)
      ? [active]
      : [];
  return (
    <>
      {change.message || change.error ? (
        <Text style={{ color: change.error ? colors.error : colors.textSecondary }} accessibilityLiveRegion="polite">
          {change.error || change.message}
        </Text>
      ) : null}
      <ModelCard
        compact
        model={{ id: 'bundled', name: BUILT_IN, author: '' }}
        facts={['Offline']}
        isDownloaded
        isActive={!active}
        disabled={change.busy || !active}
        onSelect={() => choose(null)}
      />
      {others.map(model => (
        <ModelCard key={model.id} compact model={{ id: model.id, name: model.name, author: '' }} isDownloaded isActive />
      ))}
      {recommended.map(model => (
        <ModelCard
          key={model.id}
          compact
          model={{ id: model.id, name: model.name, author: '' }}
          facts={[`${Math.round(model.size / 1024 / 1024)} MB`]}
          isActive={active?.id === model.id}
          isDownloading={change.busy && change.candidateId === model.id}
          downloadProgress={change.busy && change.candidateId === model.id ? change.fraction : undefined}
          disabled={change.busy || active?.id === model.id}
          onSelect={() => choose(model)}
        />
      ))}
      {byServer.map(models => (
        <RemoteModelServerGroup
          key={models[0]!.serverId}
          serverName={models[0]!.serverName}
          disabled={change.busy}
          onStop={embeddingModelChanger.cancel}
          rows={models.map(model => ({
            id: model.id,
            testID: `search-server-model-${model.serverId}-${model.remote.model}`,
            model: { id: model.id, name: model.name, author: '' },
            isCurrent: active?.id === model.id,
            isLoading: change.busy && change.candidateId === model.id,
            onPress: () => choose(serverSearchCandidate(model)),
          }))}
        />
      ))}
    </>
  );
}
