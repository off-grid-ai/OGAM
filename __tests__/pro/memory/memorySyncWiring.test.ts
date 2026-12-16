/**
 * Memory rides Sync on the phone: what a computer sends lands in the memory store, a removal takes
 * it out, and the Memory switch is on unless you turned it off.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MEMORY_DAY_ENTITY, MEMORY_PERSON_ENTITY, MEMORY_SUMMARY_ENTITY, MEMORY_TODO_ENTITY } from '@offgrid/sync';
import { useMemoryStore, memoryRecords } from '../../../pro/memory/memoryStore';
import { MobileStateMaterializer } from '../../../pro/sync/mobileStateMaterializer';
import { SyncPreferencesStore } from '../../../pro/sync/syncPreferences';

jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

beforeEach(async () => {
  useMemoryStore.setState({ records: {} });
  await AsyncStorage.clear();
});

it('puts and removes memory records sent by a computer', () => {
  const materializer = new MobileStateMaterializer();
  materializer.put(MEMORY_PERSON_ENTITY, 'p1', { name: 'Priya', type: 'Person' });
  materializer.put(MEMORY_DAY_ENTITY, '20261211', { text: 'Wrote the plan' });
  expect(memoryRecords().map(r => r.id).sort()).toEqual(['20261211', 'p1']);
  materializer.remove(MEMORY_PERSON_ENTITY, 'p1');
  expect(memoryRecords().map(r => r.id)).toEqual(['20261211']);
});

it('sends memory unless you turned the Memory switch off', async () => {
  const store = new SyncPreferencesStore();
  expect((await store.load()).memory).toBe(true);
  for (const entity of [MEMORY_PERSON_ENTITY, MEMORY_TODO_ENTITY, MEMORY_SUMMARY_ENTITY, MEMORY_DAY_ENTITY]) {
    expect(store.enabled(entity)).toBe(true);
  }
  await AsyncStorage.setItem('offgrid-sync-preferences-v1', JSON.stringify({ memory: false }));
  expect((await store.load()).memory).toBe(false);
  expect(store.enabled(MEMORY_TODO_ENTITY)).toBe(false);
  await AsyncStorage.setItem('offgrid-sync-preferences-v1', JSON.stringify({ chats: true }));
  expect((await store.load()).memory).toBe(true);
});
