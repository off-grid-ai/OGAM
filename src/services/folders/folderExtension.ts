// The assistant's file tools in the folders picked on this phone: look, search and read freely, and
// ask with the change on a card before every write. Names, search and edit rules are
// @offgrid/workspace, the same as Desktop. Nothing outside a picked folder can be reached: the
// system's grant covers that folder alone.

import RNFS from 'react-native-fs';
import {
  applyEdits,
  diffLines,
  formatDiff,
  matchGlob,
  SKIPPED_FOLDERS,
  WORKSPACE_TOOL_SCHEMAS,
  type TextEdit,
} from '@offgrid/workspace';
import type { ToolExtension } from '../tools/extensions';
import { askOnPhone } from '../selfSetup/setupAsks';
import { pdfExtractor } from '../pdfExtractor';
import { nativeDirectorySourceBoundary, writeTextInFolder, type NativeDirectoryCandidate } from '../sync/nativeDirectorySource';
import { useFolderStore, type ChatFolder } from './folderStore';

const TOOLS = ['list_folder', 'find_files', 'search_text', 'read_file', 'write_file'];
const MAX_ROWS = 100;
const MAX_SEARCHED = 200;
/** A file bigger than this is not searched or opened as text. */
const MAX_TEXT_BYTES = 2_000_000;
/** What one read gives a phone's model; the rest is asked for by line. */
const READ_CHARS = 8_000;
/** A regex is tried on this much of a line at most, so one huge line cannot stall a search. */
const MAX_REGEX_LINE = 2_000;

/** The same schemas, with paths explained for a phone. */
const SCHEMAS = JSON.parse(
  JSON.stringify(WORKSPACE_TOOL_SCHEMAS.filter(s => TOOLS.includes(s.function.name)))
    .split('A file or folder path. ~ is the home folder.').join('A path that starts with the folder name, like Notes/todo.md.')
    .split('PDF, Word, slides and spreadsheets as text').join('PDF as text'),
);

type Entry = NativeDirectoryCandidate & { path: string };
type Args = Record<string, unknown>;
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A path the model gave, as the folder it names and the rest inside it. */
function locate(raw: unknown): { folder: ChatFolder; inside: string } {
  const { folders } = useFolderStore.getState();
  const parts = str(raw).split('/').filter(part => part && part !== '.');
  if (parts.includes('..')) throw new Error('That path is not inside a folder you can use.');
  const named = folders.find(f => f.name === parts[0]);
  if (named) return { folder: named, inside: parts.slice(1).join('/') };
  // With one folder there is no doubt which is meant.
  if (folders.length === 1) return { folder: folders[0], inside: parts.join('/') };
  throw new Error(`Start the path with one of these folders: ${folders.map(f => f.name).join(', ')}.`);
}

async function filesIn(folder: ChatFolder): Promise<Entry[]> {
  let entries: NativeDirectoryCandidate[];
  try {
    entries = await nativeDirectorySourceBoundary.enumerate(folder.grant);
  } catch {
    throw new Error(`The phone no longer lets this app open ${folder.name}. Ask the person to add the folder again with + › Folder.`);
  }
  return entries
    .map(entry => ({ ...entry, path: entry.path ?? entry.name }))
    .filter(entry => !entry.path.split('/').slice(0, -1).some(part => SKIPPED_FOLDERS.includes(part)))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Every file in the folder a path names, or in all of them when there is no path. */
async function filesUnder(path: unknown): Promise<{ shown: string; inside: string; folder: ChatFolder; entry: Entry }[]> {
  const where = str(path) ? [locate(path)] : useFolderStore.getState().folders.map(folder => ({ folder, inside: '' }));
  const lists = await Promise.all(where.map(async ({ folder, inside }) =>
    (await filesIn(folder))
      .filter(entry => !inside || entry.path === inside || entry.path.startsWith(`${inside}/`))
      .map(entry => ({
        shown: `${folder.name}/${entry.path}`,
        // A path that names one file searches by its name; else what is left below the folder named.
        inside: inside && entry.path !== inside ? entry.path.slice(inside.length + 1) : entry.path,
        folder,
        entry,
      })),
  ));
  return lists.flat();
}

const capped = (rows: string[], none: string): string => {
  if (!rows.length) return none;
  const more = rows.length - MAX_ROWS;
  return [...rows.slice(0, MAX_ROWS), ...(more > 0 ? [`… ${more} more. Narrow the search.`] : [])].join('\n');
};

/** The file's text, through a copy the app can open, gone as soon as it is read. */
async function readText(folder: ChatFolder, entry: Entry): Promise<string> {
  const isPdf = entry.mimeType === 'application/pdf' || /\.pdf$/i.test(entry.name);
  if (!isPdf && entry.fileSize > MAX_TEXT_BYTES) throw new Error(`${entry.name} is too big to read as text.`);
  const { filePath } = await nativeDirectorySourceBoundary.stage(folder.grant, entry.sourceId, entry.name);
  try {
    if (isPdf) return await pdfExtractor.extractText(filePath, 200_000);
    const text = await RNFS.readFile(filePath, 'utf8');
    if (text.includes('\u0000')) throw new Error('binary');
    return text;
  } catch {
    throw new Error(`${entry.name} is not a file this phone can read as text. Text files and PDFs work.`);
  } finally {
    RNFS.unlink(filePath).catch(() => undefined);
  }
}

async function listFolder(args: Args): Promise<string> {
  const depth = Math.min(3, Math.max(1, Number(args.depth) || 1));
  const rows = new Map<string, string>();
  for (const { shown, inside, entry } of await filesUnder(args.path)) {
    const parts = inside.split('/');
    const base = shown.slice(0, shown.length - inside.length);
    if (parts.length <= depth) {
      rows.set(shown, `${shown} (${Math.max(1, Math.round(entry.fileSize / 1024))} KB, ${new Date(entry.modifiedAt).toISOString().slice(0, 10)})`);
    } else {
      const folder = `${base}${parts.slice(0, depth).join('/')}/`;
      rows.set(folder, folder);
    }
  }
  return capped([...rows.values()], 'No files here.');
}

async function findFiles(args: Args): Promise<string> {
  const since = Number(args.modifiedWithinDays) > 0 ? Date.now() - Number(args.modifiedWithinDays) * 86_400_000 : 0;
  const found = (await filesUnder(args.path)).filter(
    ({ inside, entry }) => matchGlob(str(args.pattern) || '*', inside) && entry.modifiedAt >= since,
  );
  return capped(found.map(f => f.shown), 'No file has a name like that.');
}

async function searchText(args: Args): Promise<string> {
  const query = str(args.query);
  if (!query) throw new Error('Give the text to find.');
  let matches: (line: string) => boolean;
  if (args.regex === true) {
    // A repeat inside a repeat, or a back-reference, can take ages on one long line and freeze the app.
    if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]|\\\d/.test(query)) {
      throw new Error('That pattern repeats inside a repeat, which can freeze the phone. Use a simpler pattern or plain text.');
    }
    const pattern = new RegExp(query, 'i');
    matches = line => pattern.test(line.slice(0, MAX_REGEX_LINE));
  } else {
    const needle = query.toLowerCase();
    matches = line => line.toLowerCase().includes(needle);
  }
  const all = (await filesUnder(args.path)).filter(({ inside, entry }) =>
    (!args.filePattern || matchGlob(str(args.filePattern), inside)) && !/^(image|video|audio|font)\//.test(entry.mimeType));
  const rows: string[] = [];
  for (const { shown, folder, entry } of all.slice(0, MAX_SEARCHED)) {
    if (rows.length > MAX_ROWS) break;
    const text = await readText(folder, entry).catch(() => '');
    text.split('\n').forEach((line, i) => {
      if (matches(line)) rows.push(`${shown}:${i + 1}: ${line.trim().slice(0, 200)}`);
    });
  }
  const unread = all.length - MAX_SEARCHED;
  return capped(rows, 'No file says that.') + (unread > 0 ? `\n${unread} more files were not searched. Name a folder inside to search them.` : '');
}

async function readFile(args: Args): Promise<string> {
  const { folder, inside } = locate(args.path);
  const entry = (await filesIn(folder)).find(e => e.path === inside);
  if (!entry) throw new Error(`There is no file ${folder.name}/${inside}. Use list_folder or find_files to see what is there.`);
  const lines = (await readText(folder, entry)).split('\n');
  const start = Math.max(1, Number(args.startLine) || 1);
  const last = Math.min(lines.length, Number(args.endLine) || lines.length);
  let end = start - 1;
  for (let used = 0; end < last && (end < start || used + lines[end].length <= READ_CHARS); end += 1) used += lines[end].length + 1;
  const text = lines.slice(start - 1, end).join('\n').slice(0, READ_CHARS);
  return end < lines.length ? `${text}\n… Lines ${start} to ${end} of ${lines.length}. Read on with startLine ${end + 1}.` : text || 'The file is empty.';
}

async function writeFile(args: Args, conversationId?: string): Promise<string> {
  const { folder, inside } = locate(args.path);
  if (!inside) throw new Error('Give the name of the file to write.');
  // Hidden files and skipped folders are not listed, so a write there could replace a file the card never showed.
  const parts = inside.split('/');
  if (parts.some(part => part.startsWith('.')) || parts.slice(0, -1).some(part => SKIPPED_FOLDERS.includes(part))) {
    throw new Error('Hidden files and folders like that cannot be written here. Pick another name.');
  }
  const current = async (): Promise<string | null> => {
    const entry = (await filesIn(folder)).find(e => e.path === inside);
    return entry ? readText(folder, entry) : null;
  };
  if (/\.pdf$/i.test(inside)) throw new Error('Only text files can be written, not a PDF.');
  const before = await current();
  let after: string;
  if (Array.isArray(args.edits) && args.edits.length) {
    if (before === null) throw new Error(`There is no file ${folder.name}/${inside} to edit. Give content to make it.`);
    const edited = applyEdits(before, args.edits as TextEdit[]);
    if (!edited.ok) throw new Error(edited.error);
    after = edited.text;
  } else if (typeof args.content === 'string') {
    after = args.content;
  } else {
    throw new Error('Give content for the whole file, or edits.');
  }
  if (after === before) return 'The file already says exactly that. Nothing changed.';
  const save = async (): Promise<string> => {
    // Stop using a folder covers a card that was already waiting.
    if (!useFolderStore.getState().folders.some(f => f.grant === folder.grant)) {
      return `${folder.name} was removed while the person was deciding. Nothing changed.`;
    }
    // The card can wait a long time: what changed in between is never written over unseen.
    if ((await current()) !== before) throw new Error('The file changed while the person was deciding. Read it again first.');
    await writeTextInFolder(folder.grant, inside, after);
    return `Saved ${folder.name}/${inside}.`;
  };
  const { answer, said } = await askOnPhone({
    title: `${before === null ? 'Make' : 'Change'} ${folder.name}/${inside}`,
    items: [],
    undo: before === null ? 'This adds a new file to your folder.' : 'This replaces what the file says now.',
    diff: formatDiff(diffLines(before ?? '', after), 1, 40),
    yes: 'Save',
    icon: 'file-text',
    conversationId,
  }, save);
  return answer === 'no' ? `${said} Do not try another way to do the same thing.` : said;
}

const RUN: Record<string, (args: Args, conversationId?: string) => Promise<string>> = {
  list_folder: listFolder,
  find_files: findFiles,
  search_text: searchText,
  read_file: readFile,
  write_file: writeFile,
};

const inUse = (): boolean => useFolderStore.getState().folders.length > 0;

export const folderExtension: ToolExtension = {
  id: 'folders',
  alwaysOffered: true,
  getSystemPromptHint: () =>
    inUse()
      ? `You can work in these folders on the person's phone: ${useFolderStore.getState().folders.map(f => f.name).join(', ')}. Start every path with the folder name. The person sees and approves every write.`
      : '',
  getOpenAISchemas: () => (inUse() ? SCHEMAS : []),
  canHandle: name => TOOLS.includes(name) && inUse(),
  enabledToolCount: () => 0,
  subscribe: listener => useFolderStore.subscribe(listener),
  async execute(call) {
    const started = Date.now();
    const content = await RUN[call.name](call.arguments ?? {}, call.context?.conversationId);
    return { toolCallId: call.id, name: call.name, content, durationMs: Date.now() - started };
  },
};
