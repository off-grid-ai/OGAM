/**
 * Every dictation used to leave its sound file in the app for good. The launch clean-up deletes people's
 * files, so what it must NOT delete is the point here: real disk listing, real chat store, real saved
 * storage; only the phone's disk and key-value storage are fakes.
 */
import { installNativeBoundary } from '../../harness/nativeBoundary';

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

function phone({ chatsFailToLoad = false } = {}) {
  const boundary = installNativeBoundary({ fs: true });
  const fs = boundary.fs!;
  const storage = require('@react-native-async-storage/async-storage');
  // The saved chats cannot be read at launch; everything else can.
  const disk = { busy: chatsFailToLoad };
  const read = storage.getItem.getMockImplementation();
  storage.getItem.mockImplementation(async (key: string) => {
    if (disk.busy && key === 'local-llm-chat-storage') throw new Error('disk busy');
    return read(key);
  });
  const { useChatStore } = require('../../../src/stores/chatStore');
  const { generationService } = require('../../../src/services/generationService');
  const { clearUnusedRecordings } = require('../../../src/services/unusedRecordings');
  const dir = `${fs.DocumentDirectoryPath}/audio-input`;
  let at = 1_760_000_000_000;
  /** A recording as the phone's recorder names it. */
  const recording = (): { name: string; path: string; mark: string } => {
    const mark = `input_${(at += 60_000)}`;
    const name = `${mark}_20261020_101500.wav`;
    fs.seedFile(`${dir}/${name}`, 64_000);
    return { mark, name, path: `${dir}/${name}` };
  };
  const chatWith = (attachments: object[], over: object = {}) => {
    const id = useChatStore.getState().createConversation('model');
    useChatStore.getState().addMessage(id, { role: 'user', content: 'hello', attachments, ...over });
    return id;
  };
  const voiceNote = (uri: string) => ({ id: `a-${uri}`, type: 'audio', uri, audioFormat: 'wav' });
  // The files were written "before this launch".
  const clear = () => clearUnusedRecordings(NOW + DAY);
  return { disk, fs, dir, storage, useChatStore, generationService, clearUnusedRecordings, recording, chatWith, voiceNote, clear, left: () => fs.listFiles(dir).map(f => f.split('/').pop()) };
}

describe('recordings left by earlier launches', () => {
  beforeEach(async () => { await require('@react-native-async-storage/async-storage').clear(); });

  it('a voice note in a chat survives, and a dictation nothing points to goes', async () => {
    const p = phone();
    const note = p.recording();
    const dictation = p.recording();
    p.chatWith([p.voiceNote(note.path)]);
    await p.clear();
    expect(p.left()).toEqual([note.name]);
    expect(dictation.name).not.toBe(note.name);
  });

  it('survives by any address: an old iPhone folder, a file:// address, an encoded one, and a message\'s own audio', async () => {
    const p = phone();
    const files = [p.recording(), p.recording(), p.recording(), p.recording()];
    p.chatWith([p.voiceNote(`/var/mobile/Containers/Data/Application/OLD/Documents/audio-input/${files[0].name}`)]);
    p.chatWith([p.voiceNote(`file://${files[1].path}`)]);
    p.chatWith([p.voiceNote(encodeURIComponent(files[2].path))]);
    p.chatWith([], { audioPath: files[3].path });
    await p.clear();
    expect(p.left().sort()).toEqual(files.map(f => f.name).sort());
  });

  it('a queued message keeps its voice note', async () => {
    const p = phone();
    const note = p.recording();
    p.generationService.enqueueMessage({ id: '1', conversationId: 'c', text: 'hi', messageText: 'hi', attachments: [p.voiceNote(note.path)] });
    await p.clear();
    expect(p.left()).toEqual([note.name]);
  });

  it('anything else the app saved keeps it too: a waiting question, a file sync still has to send', async () => {
    const p = phone();
    const [waiting, toSend, unused] = [p.recording(), p.recording(), p.recording()];
    await p.storage.setItem('local-llm-waiting-questions', JSON.stringify([{ id: '1', attachments: [p.voiceNote(waiting.path)] }]));
    await p.storage.setItem('some-pro-store', JSON.stringify({ path: toSend.path }));
    await p.clear();
    expect(p.left().sort()).toEqual([waiting.name, toSend.name].sort());
    expect(p.left()).not.toContain(unused.name);
  });

  it('a long history saved in parts keeps a note whose name is cut in two', async () => {
    const p = phone();
    const note = p.recording();
    const cut = note.path.indexOf(note.mark) + 9;
    const parts = Array.from({ length: 12 }, (_, i) => `part ${i} `);
    parts[9] += note.path.slice(0, cut);
    parts[10] = note.path.slice(cut) + parts[10];
    for (const [i, part] of parts.entries()) await p.storage.setItem(`old-chats::chunk:gen:${i}`, part);
    await p.clear();
    expect(p.left()).toEqual([note.name]);
  });

  it('deletes nothing when what is saved cannot be read, or changes while it is read', async () => {
    const p = phone();
    const file = p.recording();
    await p.storage.setItem('chats', '{}');
    p.storage.getItem.mockImplementationOnce(async () => { throw new Error('Row too big'); });
    await p.clear();
    expect(p.left()).toEqual([file.name]);
    p.storage.getAllKeys.mockImplementationOnce(async () => ['gone-meanwhile']);
    await p.clear();
    expect(p.left()).toEqual([file.name]);
  });

  it('deletes nothing until the saved chats are in memory', async () => {
    const p = phone({ chatsFailToLoad: true });
    const file = p.recording();
    const cleared = p.clear();
    for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve));
    expect(p.useChatStore.persist.hasHydrated()).toBe(false);
    expect(p.left()).toEqual([file.name]);
    // The store reads again by itself. Only then does the unused file go.
    p.disk.busy = false;
    await cleared;
    expect(p.useChatStore.persist.hasHydrated()).toBe(true);
    expect(p.left()).toEqual([]);
  });

  it('deletes nothing while chats that could not be read are kept aside', async () => {
    const p = phone();
    const file = p.recording();
    await p.storage.setItem('chats::unreadable', 'offgrid-chunked:v2:gen:3');
    await p.clear();
    expect(p.left()).toEqual([file.name]);
  });

  it('leaves this launch\'s recordings, and files that are not the recorder\'s', async () => {
    const p = phone();
    const fresh = p.recording();
    await p.clearUnusedRecordings(NOW - DAY);
    expect(p.left()).toEqual([fresh.name]);
    p.fs.seedFile(`${p.dir}/my-interview.wav`, 10);
    p.fs.seedFile(`${p.fs.DocumentDirectoryPath}/input_1760000000000_x.wav`, 10);
    await p.clear();
    expect(p.left()).toEqual(['my-interview.wav']);
    expect(await p.fs.exists(`${p.fs.DocumentDirectoryPath}/input_1760000000000_x.wav`)).toBe(true);
  });
});
