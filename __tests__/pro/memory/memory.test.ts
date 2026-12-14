/**
 * Phone memory: records from sync fill the store, the phone's own to-do changes go back through
 * Sync, and search answers by meaning when the sentence model is here and by words when it is not.
 *
 * Ours runs for real, Sync's state service included. Faked: SQLite (a real one kept in memory), the
 * sentence model handed to search (its port, MemoryEmbedder), and the phone's TCP module.
 */
import { MEMORY_PERSON_ENTITY, MEMORY_SUMMARY_ENTITY, MEMORY_TODO_ENTITY } from '@offgrid/sync';
import {
  chatSummaryCount,
  isMemoryEntity,
  listPeople,
  listTodos,
  memoryRecords,
  useMemoryStore,
} from '../../../pro/memory/memoryStore';
import { addTodo, removeTodo, setTodoDone } from '../../../pro/memory/memoryService';
import { resetMemoryVectors, searchMemory, type MemoryEmbedder } from '../../../pro/memory/memorySearch';
import { createMemoryToolExtension, SEARCH_MEMORY_TOOL } from '../../../pro/memory/memoryToolExtension';

jest.mock('@op-engineering/op-sqlite', () =>
  require('../../harness/sqliteFake').realSqliteModule({ only: ['offgrid-sync.sqlite'] }),
);
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

const sink = () => ({ recordMutation: jest.fn() });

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
    expect(s.recordMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({ entity: MEMORY_TODO_ENTITY, entityId: id, kind: 'put' }),
    );
    const plain = addTodo('Plain', {}, s);
    expect(listTodos().find(t => t.id === plain)).toMatchObject({ due: null, person: null });

    setTodoDone(id, true, s);
    expect(listTodos().find(t => t.id === id)?.status).toBe('done');
    setTodoDone(id, false, s);
    expect(listTodos().find(t => t.id === id)?.status).toBe('open');

    removeTodo(id, s);
    expect(listTodos().find(t => t.id === id)).toBeUndefined();
    expect(s.recordMutation).toHaveBeenLastCalledWith({ entity: MEMORY_TODO_ENTITY, entityId: id, kind: 'delete' });

    expect(() => addTodo('   ', {}, s)).toThrow(/needs some text/);
    expect(() => setTodoDone('gone', true, s)).toThrow(/no longer here/);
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
    expect(ext.parseToolCalls('x')).toEqual([]);
    expect(ext.stripFromVisibleText('x')).toBe('x');
    expect(ext.enabledToolCount()).toBe(0);
    // With no model given it uses the phone's sentence model, and words when there is none.
    const fallback = await createMemoryToolExtension().execute({ id: '3', name: SEARCH_MEMORY_TOOL, arguments: { query: 'priya' } });
    expect(fallback.content).toMatch(/Priya/);
  });
});
