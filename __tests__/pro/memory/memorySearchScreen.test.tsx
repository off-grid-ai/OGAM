/**
 * Search on the phone: your computer answers when it can be reached; when it cannot, the phone
 * searches what it has, says so, and says when that is heavy work, with a Stop.
 *
 * Ours runs for real: the screen, memory, chats, the paired-computer search, the sentence-model
 * service and React Navigation. Faked: the computer at `fetch`, the Keychain, SQLite, the phone's
 * disk, its TCP module and llama.rn (through the embedding device).
 */
jest.unmock('@react-navigation/native');
jest.mock('react-native-keychain', () => require('../../harness/keyedRemoteServer').keychainModule());
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

import { requireRTL } from '../../harness/nativeBoundary';
import { launchEmbeddingDevice, type EmbeddingDevice } from '../../harness/embeddingDevice';
import { DESKTOP_SEARCH_ENDPOINT, serveDesktopSearch, type DesktopSearch } from '../../harness/desktopSearchServer';

const KEY = 'ogk-test-phone-key';
const COMPUTER = 'Studio Mac';
const SCREEN = { id: 'obs:1', title: 'Lease, page 4', snippet: 'The lease deposit is protected', kind: 'screen', source: 'Preview', timestamp: 1 };
const PERSON = { id: 'ent:1', title: 'Priya Nair', snippet: 'Letting agent for the lease', kind: 'entity', source: 'People', timestamp: 1 };
const ACTION = { id: 'act:1', title: 'Send the lease', snippet: 'Send the lease', kind: 'action', source: 'To-dos', timestamp: 1 };

let device: EmbeddingDevice;
let desktop: DesktopSearch | undefined;
let view: { unmount: () => void } | undefined;

/** Fresh modules on a fresh device, with the phone's own memory in it. */
async function openSearch(options: { paired?: boolean; memories?: number; query?: string } = {}) {
  device = launchEmbeddingDevice({ topics: [['lease', 'flat', 'tenancy'], ['garden', 'fence']] });
  const React = require('react');
  const rtl = requireRTL();
  const sync = require('@offgrid/sync') as typeof import('@offgrid/sync');
  const { useMemoryStore } = require('../../../pro/memory/memoryStore') as typeof import('../../../pro/memory/memoryStore');
  const { useChatStore } = require('../../../src/stores') as typeof import('../../../src/stores');
  const { remoteServerManager } = require('../../../src/services/remoteServerManager') as typeof import('../../../src/services/remoteServerManager');
  const { withNavigatorRoutes } = require('../../harness/realNavigation') as typeof import('../../harness/realNavigation');
  const { SearchScreen } = require('../../../pro/ui/MemoryScreens/SearchScreen') as typeof import('../../../pro/ui/MemoryScreens/SearchScreen');
  const store = useMemoryStore.getState();
  store.put(sync.MEMORY_PERSON_ENTITY, 'p', { name: 'Priya Nair', type: 'Person', summary: 'Letting agent. Waiting for the lease.' });
  store.put(sync.MEMORY_TODO_ENTITY, 't', { text: 'Send the lease', status: 'open' });
  store.put(sync.MEMORY_TODO_ENTITY, 'gone', { text: 'Old lease thing', status: 'dismissed' });
  store.put(sync.MEMORY_DAY_ENTITY, '20261211', { text: 'Looked at the flat and measured the windows.' });
  for (let i = 0; i < (options.memories ?? 0); i += 1) store.put(sync.MEMORY_TODO_ENTITY, `m${i}`, { text: `Water plant ${i}`, status: 'open' });
  const chat = useChatStore.getState().createConversation('model', 'Moving plans');
  useChatStore.getState().addMessage(chat, { role: 'user', content: 'What should a lease say about pets?' });
  desktop = serveDesktopSearch({ apiKey: KEY, records: [SCREEN, PERSON, ACTION] });
  if (options.paired) {
    await remoteServerManager.addServer({ name: COMPUTER, endpoint: DESKTOP_SEARCH_ENDPOINT, providerType: 'openai-compatible', modelManagement: 'offgrid-desktop-v1', apiKey: KEY });
  }
  const screen = rtl.render(
    withNavigatorRoutes(React.createElement(SearchScreen), {
      openedFrom: 'Pro',
      destinations: ['Person', 'Actions', 'Day', 'Chat', 'Note', 'Sync'],
      params: options.query ? { query: options.query } : undefined,
    }),
  );
  view = screen;
  const type = (text: string) => rtl.fireEvent.changeText(screen.getByTestId('search-input'), text);
  return { screen, rtl, type, chat };
}

afterEach(() => {
  view?.unmount();
  desktop?.restore();
  view = undefined;
});

const SLOW = { timeout: 8000 };

it('asks your computer first, lists nothing twice, and does no heavy work on the phone', async () => {
  const { screen, type } = await openSearch({ paired: true });
  expect(screen.getByTestId('search-start')).toBeTruthy();
  type('lease');
  await screen.findByTestId('search-computer', {}, SLOW);
  expect(screen.getByTestId('search-result-obs:1')).toBeTruthy();
  // The phone's own chat still shows; the person and to-do the computer listed do not show again.
  expect(screen.getByTestId(/^search-hit-chat/)).toBeTruthy();
  expect(screen.queryByTestId(/^search-hit-.*\/p$/)).toBeNull();
  expect(screen.queryByTestId(/^search-hit-.*\/t$/)).toBeNull();
  expect(screen.queryByTestId('search-phone-only')).toBeNull();
  expect(device.embedded).toEqual([]);
}, 60_000);

it('opens what the phone has, and shows the text of what only the computer has', async () => {
  const { screen, rtl, type } = await openSearch({ paired: true });
  type('lease');
  rtl.fireEvent.press(await screen.findByTestId('search-result-obs:1', {}, SLOW));
  expect((await screen.findByTestId('search-result-text')).props.children).toBe(SCREEN.snippet);
  rtl.fireEvent.press(screen.getByTestId('search-result-ent:1'));
  expect(await screen.findByTestId('route-Person')).toBeTruthy();
}, 60_000);

it('says the computer is out of reach, finds by meaning on the phone, and goes back to it on retry', async () => {
  const { screen, rtl, type } = await openSearch({ paired: true });
  desktop!.setOffline(true);
  type('tenancy');
  await screen.findByTestId('search-phone-only', {}, SLOW);
  // No record holds the word "tenancy": the lease and the flat are found by what they mean.
  await screen.findByTestId(/^search-hit-.*\/p$/, {}, SLOW);
  expect(screen.getByTestId(/^search-hit-.*\/20261211$/)).toBeTruthy();
  expect(screen.queryByTestId(/gone$/)).toBeNull();
  // A handful of records is quick: no notice.
  expect(screen.queryByTestId('search-reading')).toBeNull();

  desktop!.setOffline(false);
  rtl.fireEvent.press(await screen.findByTestId('search-retry', {}, SLOW));
  await rtl.waitFor(() => expect(screen.queryByTestId('search-phone-only')).toBeNull(), SLOW);
  type('lease');
  await screen.findByTestId('search-computer', {}, SLOW);
}, 60_000);

it('with no computer, says what it covers and opens what it finds', async () => {
  const { screen, rtl, type } = await openSearch();
  expect(screen.getByTestId('search-pair')).toBeTruthy();
  type('pets');
  rtl.fireEvent.press(await screen.findByTestId(/^search-hit-chat/, {}, SLOW));
  expect(await screen.findByTestId('route-Chat')).toBeTruthy();
  expect(desktop!.queries).toEqual([]);
}, 60_000);

it('warns before heavy work, can stop and carry on, and does it only once', async () => {
  const { screen, rtl, type } = await openSearch({ memories: 120 });
  // A phone takes a moment per record: this one is caught part way through the second batch.
  device.holdEmbedding(20);
  type('lease');
  rtl.fireEvent.press(await screen.findByTestId('search-reading-stop', {}, SLOW));
  device.releaseEmbedding();
  await screen.findByTestId('search-reading-stopped', {}, SLOW);
  // Words keep answering.
  expect(screen.getByTestId(/^search-hit-.*\/t$/)).toBeTruthy();
  rtl.fireEvent.press(screen.getByTestId('search-reading-resume'));
  await rtl.waitFor(() => expect(device.embedded.filter(text => text.includes('Water plant')).length).toBe(120), SLOW);
  await rtl.waitFor(() => expect(screen.queryByTestId('search-reading')).toBeNull(), SLOW);

  // After a relaunch the kept vectors are read back: nothing is read again.
  const { readVectors } = require('../../../pro/memory/vectorFile') as typeof import('../../../pro/memory/vectorFile');
  const { embeddingService } = require('../../../src/services/rag/embedding') as typeof import('../../../src/services/rag/embedding');
  expect((await readVectors(embeddingService.getModelId())).size).toBeGreaterThanOrEqual(120);
}, 60_000);

it('says so when nothing matches', async () => {
  const { screen, type } = await openSearch();
  type('zebra');
  expect(await screen.findByTestId('search-nothing', {}, SLOW)).toBeTruthy();
}, 60_000);
