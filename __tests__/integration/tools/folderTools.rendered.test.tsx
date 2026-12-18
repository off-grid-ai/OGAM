/**
 * A folder on the phone for the assistant: picked in the system's picker, read through its file tools,
 * written only after the person sees the change and taps Save. The real tools, store and card; the
 * folder itself is the native boundary.
 */
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';

const GRANT = 'content://com.android.externalstorage.documents/tree/primary%3ANotes';

function setup() {
  installNativeBoundary({ fs: true });
  const picker = require('@react-native-documents/picker');
  picker.pickDirectory = async () => ({ uri: GRANT });
  const { NativeModules, Platform } = require('react-native');
  Platform.OS = 'android';
  const files = new Map<string, string>([
    ['todo.md', 'milk\nbread'],
    ['work/plan.md', 'Ship the beta\nTell everyone'],
    ['node_modules/x/readme.md', 'Ship'],
    ['photo.jpg', 'x'],
  ]);
  NativeModules.SyncDirectorySourceModule = {
    enumerate: async (grant: string) => {
      if (grant !== GRANT) throw new Error('no access');
      return [...files].map(([path, text]) => ({
        sourceId: `id:${path}`, name: path.split('/').pop(), path, mimeType: path.endsWith('.jpg') ? 'image/jpeg' : 'text/markdown',
        fileSize: text.length, createdAt: '2026-12-01T00:00:00Z', modifiedAt: Date.parse('2026-12-01'),
      }));
    },
    stage: async (_grant: string, id: string, name: string) => {
      const RNFS = require('react-native-fs');
      const filePath = `${RNFS.DocumentDirectoryPath}/${name}`;
      await RNFS.writeFile(filePath, files.get(id.slice(3)) ?? '', 'utf8');
      return { filePath, name };
    },
    writeText: async (_grant: string, path: string, text: string) => { files.set(path, text); },
  };
  const { folderExtension } = require('../../../src/services/folders/folderExtension');
  const { addFolder, removeFolder } = require('../../../src/services/folders/folderStore');
  const run = async (name: string, args: object): Promise<string> =>
    (await folderExtension.execute({ id: '1', name, arguments: args })).content;
  return { files, folderExtension, addFolder, removeFolder, run };
}

const tools = (extension: { getOpenAISchemas(): { function: { name: string } }[] }) =>
  extension.getOpenAISchemas().map(s => s.function.name);

describe('a folder on this phone', () => {
  it('has no file tools until a folder is picked, and none again once it is taken back', async () => {
    const { folderExtension, addFolder, removeFolder } = setup();
    expect(tools(folderExtension)).toEqual([]);
    expect(await addFolder()).toBe(true);
    expect(tools(folderExtension)).toEqual(['list_folder', 'find_files', 'search_text', 'read_file', 'write_file']);
    expect(folderExtension.getSystemPromptHint()).toContain('Notes');
    removeFolder('Notes');
    expect(tools(folderExtension)).toEqual([]);
  });

  it('looks, finds, searches and reads inside it, and never outside', async () => {
    const { addFolder, run } = setup();
    await addFolder();
    const listed = await run('list_folder', { path: 'Notes' });
    expect(listed).toContain('Notes/todo.md');
    expect(listed).toContain('Notes/work/');
    expect(listed).not.toContain('node_modules');
    expect(await run('find_files', { pattern: '*.md' })).toBe('Notes/todo.md\nNotes/work/plan.md');
    expect(await run('search_text', { query: 'ship' })).toBe('Notes/work/plan.md:1: Ship the beta');
    expect(await run('read_file', { path: 'Notes/todo.md' })).toBe('milk\nbread');
    expect(await run('read_file', { path: 'Notes/todo.md', startLine: 2 })).toBe('bread');
    await expect(run('read_file', { path: 'Notes/../../secret.txt' })).rejects.toThrow(/not inside/);
  });

  it('shows the change first; Save writes it, Not now leaves the file alone', async () => {
    const { addFolder, run, files } = setup();
    await addFolder();
    const React = require('react');
    const rtl = requireRTL();
    const { SetupAskCards } = require('../../../src/components/SetupAskCards');
    const view = rtl.render(React.createElement(SetupAskCards));
    const edit = { path: 'Notes/todo.md', edits: [{ oldText: 'milk', newText: 'oat milk' }] };

    const refused = run('write_file', edit);
    expect(await view.findByText('Change Notes/todo.md')).toBeTruthy();
    expect(view.getByText(/\+.*oat milk/)).toBeTruthy();
    expect(files.get('todo.md')).toBe('milk\nbread');
    await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('setup-ask-no')); });
    expect(await refused).toContain('said no');
    expect(files.get('todo.md')).toBe('milk\nbread');

    const saved = run('write_file', edit);
    expect(await view.findByText('Save')).toBeTruthy();
    await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('setup-ask-yes')); });
    expect(await saved).toBe('Saved Notes/todo.md.');
    expect(files.get('todo.md')).toBe('oat milk\nbread');
    view.unmount();
  });
});
