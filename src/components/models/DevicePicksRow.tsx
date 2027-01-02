import React, { useMemo } from 'react';
import { useAppStore } from '../../stores';
import { useDownloadStore } from '../../stores/downloadStore';
import { makeModelKey } from '../../utils/modelKey';
import { chatModelName } from '../../utils/modelHelpers';
import { CATALOG, determineCredibility, HELPER_WORDS, modelStory } from '@offgrid/models';
import { devicePicks, pickRepo, type DevicePick } from '../../services/devicePicks';
import { useBestVersions } from '../../services/modelVersions';
import { useWithRemoteCatalog } from '../../stores/modelCatalogStore';
import { isHalfDownload } from '../../services/halfDownload';
import { startModelDownload } from '../../services/startModelDownload';
import { activeModelService } from '../../services/activeModelService';
import { PicksRow, type PickItem, type PickState } from './PicksRow';

interface Props {
  ramGB: number;
  onChat: () => void;
  onOpen: (model: DevicePick['model']) => void;
  /** A pick's download could not start or stopped: the screen says why. */
  onDownloadFailed: (error: Error) => void;
}

/** The chat picks: the shared catalog and picking rule; a finished pick becomes the active chat
 *  model and offers "Chat now". */
export const DevicePicksRow: React.FC<Props> = ({ ramGB, onChat, onOpen, onDownloadFailed }) => {
  const catalog = useWithRemoteCatalog('models', CATALOG);
  const picks = useBestVersions(useMemo(() => devicePicks(ramGB, catalog), [ramGB, catalog]));
  const downloadedModels = useAppStore(s => s.downloadedModels);
  const activeModelId = useAppStore(s => s.activeModelId);
  const downloads = useDownloadStore(s => s.downloads);

  // The model may be here in another size or for another engine: that copy answers, so it is never downloaded twice.
  const copyOf = (pick: DevicePick) => {
    const copies = downloadedModels.filter(m => (m.fileName === pick.file.name || chatModelName(m) === pick.model.name) && !isHalfDownload(m));
    return copies.find(m => m.id === activeModelId) ?? copies.find(m => m.fileName === pick.file.name) ?? copies[0];
  };

  const stateFor = (pick: DevicePick): PickState => {
    const downloaded = copyOf(pick);
    if (downloaded && activeModelId === downloaded.id) {
      return { kind: 'active', next: { label: 'Chat now', icon: 'message-circle', onPress: onChat } };
    }
    if (downloaded) return { kind: 'use', onUse: () => activeModelService.selectTextModel(downloaded.id) };
    const entry = downloads[makeModelKey(pickRepo(pick), pick.file.name)];
    if (entry && entry.status !== 'failed' && entry.status !== 'completed') {
      return { kind: 'downloading', progress: entry.progress ?? 0 };
    }
    return {
      kind: 'download',
      onDownload: () => {
        startModelDownload(pickRepo(pick), pick.file, {
          onRegistered: model => activeModelService.selectTextModel(model.id),
          onError: onDownloadFailed,
        }).catch(onDownloadFailed);
      },
    };
  };

  const helperOf = (pick: DevicePick) => {
    const story = modelStory(pick.model.id);
    return story.kind === 'known' ? HELPER_WORDS[story.level].name : undefined;
  };
  // The smartest leads: it is the one most people should have.
  const items: PickItem[] = [...picks].reverse().map(pick => ({
    slot: pick.slot, name: pick.model.name, sizeBytes: copyOf(pick)?.fileSize ?? pick.sizeBytes, state: stateFor(pick), helper: helperOf(pick),
    onOpen: () => onOpen(pick.model),
    madeByOffGrid: determineCredibility(pick.model.id.split('/')[0] ?? '') === 'offgrid',
  }));
  return <PicksRow items={items} />;
};
