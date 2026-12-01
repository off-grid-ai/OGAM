/**
 * Keeps thinking per model: whenever the active text model changes (local pick, remote pick, or a
 * remote model cleared back to local), its own thinking switch and budget become the live ones.
 *
 * The SINGLE place the active-model key for thinking is derived; the store owns the swap
 * (appStore.setThinkingModel) and records every later thinking choice against that key.
 * SINGLETON, like loadPolicySync: repeated calls return the same unsubscribe.
 */
import { useAppStore, useRemoteServerStore } from '../stores';
import { selectedTextModelIdOf } from './activeModelService/selectedTextModel';

/** The active text model's key in settings.thinkingByModel; remote preferred over local, and the
 *  local id chosen the way useActiveTextModel chooses it (selectedTextModelIdOf), so the thinking
 *  switch belongs to the model the chat shows. */
function modelThinkingKey(i: {
  activeServerId: string | null;
  activeRemoteTextModelId: string | null;
  localModelId: string | null;
}): string | null {
  if (i.activeServerId && i.activeRemoteTextModelId) {
    return `remote:${i.activeServerId}:${i.activeRemoteTextModelId}`;
  }
  return i.localModelId ? `local:${i.localModelId}` : null;
}

let activeUnsubscribe: (() => void) | null = null;

export function startModelThinkingSync(): () => void {
  if (activeUnsubscribe) return activeUnsubscribe;
  const apply = (): void => {
    const remote = useRemoteServerStore.getState();
    useAppStore.getState().setThinkingModel(
      modelThinkingKey({
        activeServerId: remote.activeServerId,
        activeRemoteTextModelId: remote.activeRemoteTextModelId,
        localModelId: selectedTextModelIdOf(useAppStore.getState()),
      }),
    );
  };
  apply();
  const offApp = useAppStore.subscribe(apply);
  const offRemote = useRemoteServerStore.subscribe(apply);
  activeUnsubscribe = () => {
    offApp();
    offRemote();
    activeUnsubscribe = null;
  };
  return activeUnsubscribe;
}
