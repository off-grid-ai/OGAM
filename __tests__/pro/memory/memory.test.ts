/**
 * Phone memory: records from sync fill the store, the phone's own to-do changes go back through
 * Sync, and search answers by meaning when the sentence model is here and by words when it is not.
 *
 * Ours runs for real, Sync's state service included. Faked: SQLite (a real one kept in memory), the
 * sentence model handed to search (its port, MemoryEmbedder), and the phone's TCP module.
 */
import { MEMORY_DAY_ENTITY, MEMORY_PERSON_ENTITY, MEMORY_SUMMARY_ENTITY, MEMORY_TODO_ENTITY } from '@offgrid/sync';
import {
  chatSummaryCount,
  isMemoryEntity,
  listDays,
  listPeople,
  listSuggestions,
  listTodos,
  memoryRecords,
  peopleIn,
  todosFor,
  useMemoryStore,
} from '../../../pro/memory/memoryStore';
import {
  acceptTodo,
  addTodo,
  editTodo,
  removeTodo,
  restoreTodo,
  setPersonType,
  setTodoDone,
  type MemoryMutationSink,
} from '../../../pro/memory/memoryService';
import { dueGroup, dueInWords, dueLabel, endOfDay, addDays, dayKey, dayLabel } from '../../../pro/memory/dueDate';
import { resetMemoryVectors, searchMemory, type MemoryEmbedder } from '../../../pro/memory/memorySearch';
import { createMemoryToolExtension, SEARCH_MEMORY_TOOL } from '../../../pro/memory/memoryToolExtension';

jest.mock('@op-engineering/op-sqlite', () =>
  require('../../harness/sqliteFake').realSqliteModule({ only: ['offgrid-sync.sqlite'] }),
);
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

/** Keeps what would go to your computer. */
function sink(): MemoryMutationSink & { sent: Parameters<MemoryMutationSink['recordMutation']>[0][] } {
  const sent: Parameters<MemoryMutationSink['recordMutation']>[0][] = [];
  return { sent, recordMutation: mutation => void sent.push(mutation) };
}

/** A sentence model that maps text to word counts over a tiny vocabulary: same meaning, same vector. */
function embedder(loaded = true): MemoryEmbedder & { embed: jest.Mock; load: jest.Mock } {
  const vocab = ['design', 'flight', 'deck', 'launch', 'priya'];
  let ready = loaded;
  return {
    isLoaded: () => ready,
    load: jest.fn(async () => {
      ready = true;
    }),
    embed: jest.fn(async (text: string) => vocab.map(w => (text.toLowerCase().includes(w) ? 1 : 0))),
  };
}

beforeEach(() => {
  useMemoryStore.setState({ records: {} });
  resetMemoryVectors();
});

describe('phone memory', () => {
  it('holds what sync brings, and lists people and to-dos the way you read them', () => {
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'p2', { name: 'Zed', type: 'Person', summary: null });
    store.put(MEMORY_PERSON_ENTITY, 'p1', { name: 'Ana', type: 'Company', summary: 'Supplier' });
    store.put(MEMORY_PERSON_ENTITY, 'p0', { name: '', type: 'Person' });
    store.put(MEMORY_TODO_ENTITY, 't1', { text: 'Later', status: 'open', created_at: 1 });
    store.put(MEMORY_TODO_ENTITY, 't2', { text: 'Soon', status: 'open', due_at: 5, created_at: 2, entity_name: 'Ana', due: 'Friday' });
    store.put(MEMORY_TODO_ENTITY, 't3', { text: 'Done one', status: 'done', created_at: 3 });
    store.put(MEMORY_TODO_ENTITY, 't4', { text: 'A suggestion', status: 'suggested' });
    store.put(MEMORY_TODO_ENTITY, 't5', { text: 'Newer', status: 'open', created_at: 9 });
    store.put(MEMORY_TODO_ENTITY, 't6', { status: 'open' });
    store.put(MEMORY_TODO_ENTITY, 't7', { text: 'No status yet', created_at: 0 });
    store.put(MEMORY_PERSON_ENTITY, 'p3', { name: 'Mystery' });
    store.put(MEMORY_SUMMARY_ENTITY, 'c1', { summary: 'Trip' });

    expect(listPeople().map(p => [p.name, p.type, p.summary])).toEqual([
      ['Ana', 'Company', 'Supplier'],
      ['Mystery', 'Unknown', null],
      ['Zed', 'Person', null],
    ]);
    expect(listTodos().map(t => t.text)).toEqual(['Soon', 'Newer', 'Later', 'No status yet', 'Done one']);
    expect(listTodos()[0]).toMatchObject({ person: 'Ana', due: 'Friday', dueAt: 5 });
    expect(chatSummaryCount()).toBe(1);
    expect(memoryRecords().length).toBe(12);
    expect(isMemoryEntity(MEMORY_TODO_ENTITY)).toBe(true);
    expect(isMemoryEntity('message')).toBe(false);

    store.remove(MEMORY_SUMMARY_ENTITY, 'c1');
    store.remove(MEMORY_SUMMARY_ENTITY, 'missing');
    expect(chatSummaryCount()).toBe(0);
  });

  it('a to-do added, ticked and removed on the phone goes through Sync', () => {
    const s = sink();
    const id = addTodo('  Call the bank ', { due: 'tomorrow', person: 'Ana' }, s);
    expect(listTodos()[0]).toMatchObject({ id, text: 'Call the bank', status: 'open', due: 'tomorrow', person: 'Ana' });
    expect(s.sent.at(-1)).toMatchObject({ entity: MEMORY_TODO_ENTITY, entityId: id, kind: 'put' });
    const plain = addTodo('Plain', {}, s);
    expect(listTodos().find(t => t.id === plain)).toMatchObject({ due: null, person: null });

    setTodoDone(id, true, s);
    expect(listTodos().find(t => t.id === id)?.status).toBe('done');
    setTodoDone(id, false, s);
    expect(listTodos().find(t => t.id === id)?.status).toBe('open');

    // Dismissed, not erased: your computer then knows not to suggest it again, and Undo has it back.
    setTodoDone(id, true, s);
    const was = removeTodo(id, s);
    expect(listTodos().find(t => t.id === id)).toBeUndefined();
    expect(s.sent.at(-1)).toMatchObject({ entityId: id, kind: 'put', fields: { status: 'dismissed' } });
    restoreTodo(id, was, s);
    expect(listTodos().find(t => t.id === id)?.status).toBe('done');

    expect(() => addTodo('   ', {}, s)).toThrow(/needs some text/);
    expect(() => setTodoDone('gone', true, s)).toThrow(/no longer here/);
  });

  it('a day in the words of a to-do becomes its date', () => {
    const tomorrow = addDays(new Date(), 1);
    const id = addTodo('Call the bank tomorrow', {}, sink());
    const todo = listTodos().find(t => t.id === id)!;
    expect(dayKey(new Date(todo.dueAt!))).toBe(dayKey(tomorrow));
    expect(dueLabel(todo)).toBe('Tomorrow');
    expect(todo.due).toBe(dueInWords(todo.dueAt!));
  });

  it('edits what a to-do says, when it is due and who it is about, and keeps a date that is only words', () => {
    const s = sink();
    useMemoryStore.getState().put(MEMORY_TODO_ENTITY, 't', {
      text: 'Send deck', status: 'open', due: 'after the launch', entity_name: 'Ana', source_app: 'Slack', priority: 'high',
    });
    editTodo('t', { text: ' Send the deck ', person: ' Priya ' }, s);
    expect(listTodos()[0]).toMatchObject({ text: 'Send the deck', person: 'Priya', due: 'after the launch', dueAt: null });
    expect(s.sent.at(-1)!.fields).toMatchObject({ source_app: 'Slack', priority: 'high' });

    const friday = endOfDay(addDays(new Date(), 3));
    editTodo('t', { text: 'Send the deck', person: '', dueAt: friday }, s);
    expect(listTodos()[0]).toMatchObject({ person: null, dueAt: friday, due: dueInWords(friday) });
    editTodo('t', { text: 'Send the deck', person: null, dueAt: null }, s);
    expect(listTodos()[0]).toMatchObject({ due: null, dueAt: null });
    expect(() => editTodo('t', { text: ' ', person: null }, s)).toThrow(/needs some text/);
  });

  it('a suggestion waits apart until you keep, edit or dismiss it', () => {
    const store = useMemoryStore.getState();
    for (const id of ['a', 'b', 'c']) store.put(MEMORY_TODO_ENTITY, id, { text: id, status: 'suggested', created_at: id.charCodeAt(0) });
    expect(listSuggestions().map(t => t.id)).toEqual(['c', 'b', 'a']);
    expect(listTodos()).toEqual([]);
    acceptTodo('a', sink());
    editTodo('b', { text: 'b, with Ana', person: 'Ana' }, sink());
    expect(removeTodo('c', sink())).toBe('suggested');
    expect(listSuggestions()).toEqual([]);
    expect(listTodos().map(t => t.text).sort()).toEqual(['a', 'b, with Ana']);
    restoreTodo('c', 'suggested', sink());
    expect(listSuggestions().map(t => t.id)).toEqual(['c']);
  });

  it('corrects what kind of thing a name is, but never makes two of the same', () => {
    const s = sink();
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'p', { name: 'Harbour', type: 'Person' });
    store.put(MEMORY_PERSON_ENTITY, 'q', { name: 'harbour', type: 'Project' });
    setPersonType('p', 'Company', s);
    expect(listPeople().find(p => p.id === 'p')?.type).toBe('Company');
    expect(s.sent).toHaveLength(1);
    setPersonType('p', 'Company', s);
    expect(s.sent).toHaveLength(1);
    expect(() => setPersonType('p', 'Project', s)).toThrow(/already have one/);
  });

  it('knows whose to-dos are whose, which days were written up, and who a day names', () => {
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya Nair', type: 'Person' });
    store.put(MEMORY_PERSON_ENTITY, 't', { name: 'Tom Becker', type: 'Person' });
    store.put(MEMORY_PERSON_ENTITY, 'e', { name: 'Elm Street move', type: 'Project' });
    store.put(MEMORY_TODO_ENTITY, '1', { text: 'Lease', status: 'open', entity_name: 'priya nair ' });
    store.put(MEMORY_TODO_ENTITY, '2', { text: 'Quote', status: 'open', entity_name: 'Tom Becker' });
    store.put(MEMORY_DAY_ENTITY, '20261210', { text: 'Older' });
    store.put(MEMORY_DAY_ENTITY, '20261211', { text: 'Newer' });
    store.put(MEMORY_DAY_ENTITY, 'nope', { text: 'Ignored' });
    expect(todosFor('Priya Nair').map(t => t.id)).toEqual(['1']);
    expect(listDays().map(d => d.key)).toEqual([20261211, 20261210]);
    // A first name is enough for a person, inside another word it is not; a project needs its whole name.
    const text = 'The tomato soup was late. Asked Tom, then Priya, about Elm Street.';
    expect(peopleIn(text, listPeople()).map(p => p.name)).toEqual(['Tom Becker', 'Priya Nair']);
  });

  it('says when something is due the way a person would', () => {
    const now = new Date(2026, 11, 16, 10).getTime();
    const at = (day: number, hour?: number) => hour === undefined ? endOfDay(new Date(2026, 11, day)) : new Date(2026, 11, day, hour).getTime();
    const label = (dueAt: number) => dueLabel({ due: null, dueAt }, now);
    expect([label(at(16)), label(at(17)), label(at(15))]).toEqual(['Today', 'Tomorrow', 'Yesterday']);
    expect(label(at(16, 17))).toMatch(/^Today, /);
    expect(label(at(21))).toBe(dueInWords(at(21)));
    expect(dueLabel({ due: 'after the launch', dueAt: null }, now)).toBe('after the launch');
    const group = (dueAt: number | null) => dueGroup({ dueAt }, now);
    // Due at eight this morning is still today's, not overdue.
    expect([group(at(15)), group(at(16, 8)), group(at(17)), group(null)]).toEqual(['overdue', 'today', 'later', 'none']);
    expect(dayKey(new Date(2026, 11, 11))).toBe(20261211);
    expect(dayLabel(20261211)).toMatch(/11/);
  });

  it('a to-do with no sink given uses Sync itself', async () => {
    const { stateSyncService } = require('../../../pro/sync/stateSyncService') as
      typeof import('../../../pro/sync/stateSyncService');
    await stateSyncService.start();
    await stateSyncService.whenReady();
    const before = stateSyncService.opCount();
    const id = addTodo('Through Sync');
    setTodoDone(id, true);
    removeTodo(id);
    expect(stateSyncService.opCount()).toBe(before + 3);
    await stateSyncService.stop();
  });

  it('search finds by meaning, keeps vectors, and loads the model when it is not loaded', async () => {
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya', type: 'Person', summary: 'Design lead' });
    store.put(MEMORY_TODO_ENTITY, 't', { text: 'Book the flight', status: 'open' });
    store.put(MEMORY_SUMMARY_ENTITY, 'c', { summary: '' });
    const model = embedder(false);

    const hits = await searchMemory('who does design', model);
    expect(model.load).toHaveBeenCalled();
    expect(hits[0]!.record.id).toBe('p');
    const calls = model.embed.mock.calls.length;
    await searchMemory('flight', model, 1);
    expect(model.embed.mock.calls.length).toBe(calls + 1);

    expect(await searchMemory('   ', model)).toEqual([]);
    useMemoryStore.setState({ records: {} });
    expect(await searchMemory('x', model)).toEqual([]);
  });

  it('a question that has nothing to do with anyone finds nobody, by meaning or by words', async () => {
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya', type: 'Person', summary: 'Design lead in this team, what is it' });
    store.put(MEMORY_TODO_ENTITY, 't', { text: 'Book the flight', status: 'open' });
    const question = 'What time is it in Tokyo?';
    expect(await searchMemory(question, embedder())).toEqual([]);
    expect(await searchMemory(question, null)).toEqual([]);
    const asked = await createMemoryToolExtension(() => embedder()).execute({ id: 'c', name: SEARCH_MEMORY_TOOL, arguments: { query: question } });
    expect(asked.content).toBe('Nothing in memory matches that.');
    // A name is found however far its meaning is.
    const far: MemoryEmbedder = { isLoaded: () => true, load: async () => undefined, embed: async () => [0, 0] };
    expect((await searchMemory('Who is Priya?', far)).map(h => h.record.id)).toEqual(['p']);
  });

  it('search falls back to plain words with no model or a failing one', async () => {
    useMemoryStore.getState().put(MEMORY_TODO_ENTITY, 't', { text: 'Book the flight', status: 'open' });
    expect((await searchMemory('flight times', null)).map(h => h.record.id)).toEqual(['t']);
    expect(await searchMemory('a b', null)).toEqual([]);
    const broken = embedder();
    broken.embed.mockRejectedValue(new Error('no model'));
    expect((await searchMemory('flight', broken)).map(h => h.record.id)).toEqual(['t']);
    const zero: MemoryEmbedder = { isLoaded: () => true, load: async () => undefined, embed: async () => [0, 0] };
    expect((await searchMemory('book', zero))[0]!.score).toBeCloseTo(0.2);
  });

  it('the assistant gets search_memory only when there is memory', async () => {
    const ext = createMemoryToolExtension(() => null);
    expect(ext.getOpenAISchemas!()).toEqual([]);
    expect(ext.getSystemPromptHint()).toBe('');
    useMemoryStore.getState().put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya', type: 'Person', summary: 'Design lead' });
    useMemoryStore.getState().put(MEMORY_SUMMARY_ENTITY, 'c', { summary: 'Priya trip' });
    expect(ext.getOpenAISchemas!()[0].function.name).toBe(SEARCH_MEMORY_TOOL);
    expect(ext.getSystemPromptHint()).toMatch(/search_memory/);
    const found = await ext.execute({ id: '1', name: SEARCH_MEMORY_TOOL, arguments: { query: 'priya' } });
    expect(found.content).toMatch(/Person or thing: Priya — Person — Design lead/);
    expect(found.content).toMatch(/Past chat: Priya trip/);
    const none = await ext.execute({ id: '2', name: SEARCH_MEMORY_TOOL, arguments: {} });
    expect(none.content).toBe('Nothing in memory matches that.');
    expect(ext.canHandle(SEARCH_MEMORY_TOOL)).toBe(true);
    expect(ext.canHandle('web_search')).toBe(false);
    expect(ext.enabledToolCount()).toBe(0);
    // With no model given it uses the phone's sentence model, and words when there is none.
    const fallback = await createMemoryToolExtension().execute({ id: '3', name: SEARCH_MEMORY_TOOL, arguments: { query: 'priya' } });
    expect(fallback.content).toMatch(/Priya/);
  });
});
