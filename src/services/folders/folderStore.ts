// The folders on this phone the assistant may work in, picked by the person. The grant is the
// system's own (an Android tree uri, an iOS bookmark), so it stays on this phone and never syncs.

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createHydrationGatedStorage } from '../../utils/hydrationGatedStorage';
import { pickFolder } from '../sync/nativeDirectorySource';

export interface ChatFolder {
  /** Its name, unique here: the first part of every path the assistant uses. */
  name: string;
  grant: string;
}

interface FolderState {
  folders: ChatFolder[];
}

const gated = createHydrationGatedStorage<FolderState>();

export const useFolderStore = create<FolderState>()(
  persist((): FolderState => ({ folders: [] }), {
    name: 'offgrid-chat-folders',
    storage: gated.storage,
    onRehydrateStorage: gated.onRehydrateStorage(),
    merge: gated.merge<FolderState>(),
  }),
);
gated.attach(useFolderStore);

/** Opens the system's folder picker and keeps what was picked. False when the person backed out. */
export async function addFolder(): Promise<boolean> {
  const picked = await pickFolder();
  if (!picked) return false;
  useFolderStore.setState(({ folders }) => {
    if (folders.some(f => f.grant === picked.grant)) return { folders };
    let name = picked.name;
    for (let n = 2; folders.some(f => f.name === name); n += 1) name = `${picked.name} ${n}`;
    return { folders: [...folders, { name, grant: picked.grant }] };
  });
  return true;
}

/** The assistant can no longer use it. The folder and its files are untouched. */
export function removeFolder(name: string): void {
  useFolderStore.setState(({ folders }) => ({ folders: folders.filter(f => f.name !== name) }));
}
