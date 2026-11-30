/**
 * Keeps thinking per model: whenever the active text model changes (local pick, remote pick, or a
 * remote model cleared back to local), its own thinking switch and budget become the live ones.
 *
 * The SINGLE place the active-model key for thinking is derived; the store owns the swap
 * (appStore.setThinkingModel) and records every later thinking choice against that key.
 * SINGLETON, like loadPolicySync: repeated calls return the same unsubscribe.
 */
import { useAppStore, useRemoteServerStore } from '../stores';

/** The active text model's key in settings.thinkingByModel; remote preferred over local, the same
 *  rule as useActiveTextModel. */
export function modelThinkingKey(i: {
  activeServerId: string | null;
  activeRemoteTextModelId: string | null;
  activeModelId: string | null;
}): string | null {
  if (i.activeServerId && i.activeRemoteTextModelId) {
    return `remote:${i.activeServerId}:${i.activeRemoteTextModelId}`;
  }
  return i.activeModelId ? `local:${i.activeModelId}` : null;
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
        activeModelId: useAppStore.getState().activeModelId,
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
