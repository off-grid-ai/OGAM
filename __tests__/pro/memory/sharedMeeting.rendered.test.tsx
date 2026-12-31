/**
 * A meeting someone shared, taken in on the phone.
 *
 * SPEC: the page's "Open in Off Grid AI" opens Meetings, which offers the meeting and fetches nothing
 * until the person agrees. A link can also be pasted. The meeting then has its speakers, words, summary,
 * people, action items and recording, says who shared it, and is searchable. A dropped line or a full
 * disk keeps the words and says how to go on. The same link twice opens the same meeting and uses no
 * open. The key never goes to a server or to the person's other devices.
 *
 * The real Meetings screens in a real navigator, over the real stores, sync log and importer. Device
 * boundaries only: the disk, SQLite (a real one in memory), the network and the native piece opener
 * (harness/meetingShareRelay), and the system that hands links over.
 */
jest.unmock('@react-navigation/native');
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});
jest.mock('@op-engineering/op-sqlite', () =>
  require('../../harness/sqliteFake').realSqliteModule({ only: ['offgrid-sync.sqlite'] }),
);

import type React from 'react';
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';
import { MEETING, RECORDING, appLink, installMeetingShareRelay, type MeetingShareRelay } from '../../harness/meetingShareRelay';
import type { NativeFileSystemBoundary } from '../../harness/nativeFileSystem';
import { proIsPresent } from '../helpers/requirePro';

const describePro = proIsPresent() ? describe : describe.skip;
const FOLDER = '/docs/meetings';

describePro('A meeting someone shared', () => {
  let net: MeetingShareRelay;
  let disk: NativeFileSystemBoundary;
  let rtl: ReturnType<typeof requireRTL>;
  let appState: (state: string) => void;
  let stops: (() => void)[];

  beforeEach(async () => {
    const boundary = installNativeBoundary({ fs: true });
    disk = boundary.fs!;
    net = installMeetingShareRelay(disk);
    rtl = requireRTL();
    stops = [];
    const { AppState } = require('react-native');
    const heard: ((state: string) => void)[] = [];
    appState = state => heard.forEach(listener => listener(state));
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (state: string) => void) => {
      heard.push(listener);
      return { remove: () => undefined };
    }) as never);
  });
  afterEach(() => {
    rtl.cleanup();
    for (const stop of stops) stop();
  });

  /** The app: its Meetings screens, and what core and Pro start beside them. */
  function openApp({ pro = true, locked = false }: { pro?: boolean; locked?: boolean } = {}) {
    const ReactRuntime = require('react') as typeof React;
    const { Linking, Text } = require('react-native');
    const { NavigationContainer, createNavigationContainerRef } = require('@react-navigation/native');
    const { createNativeStackNavigator } = require('@react-navigation/native-stack');
    const { MeetingsScreen } = require('../../../pro/ui/MemoryScreens/MeetingsScreen');
    const { MeetingScreen } = require('../../../pro/ui/MemoryScreens/MeetingScreen');
    const { startSharedMeetings } = require('../../../pro/memory/sharedMeetings');
    const { openPendingSharedMeeting, startSharedMeetingEntry } = require('../../../src/services/sharedMeetingEntry');
    const { useAppStore } = require('../../../src/stores/appStore');
    useAppStore.getState().setProActive(pro);
    let handOver: (event: { url: string }) => void = jest.fn();
    jest.spyOn(Linking, 'addEventListener').mockImplementation(((_: string, listener: typeof handOver) => {
      handOver = listener;
      return { remove: () => undefined };
    }) as never);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null as never);

    const navigation = createNavigationContainerRef();
    const Stack = createNativeStackNavigator();
    const line = (name: string) => () => ReactRuntime.createElement(Text, { testID: `route-${name}` }, name);
    const view = rtl.render(
      ReactRuntime.createElement(
        NavigationContainer,
        { ref: navigation },
        ReactRuntime.createElement(
          Stack.Navigator,
          { screenOptions: { headerShown: false } },
          ReactRuntime.createElement(Stack.Screen, { name: 'Home', component: line('Home') }),
          ReactRuntime.createElement(Stack.Screen, { name: 'ProDetail', component: line('ProDetail') }),
          ReactRuntime.createElement(Stack.Screen, { name: 'Sync', component: line('Sync') }),
          ReactRuntime.createElement(Stack.Screen, { name: 'Meetings', component: MeetingsScreen }),
          ReactRuntime.createElement(Stack.Screen, { name: 'Meeting', component: MeetingScreen }),
        ),
      ),
    );
    stops.push(
      startSharedMeetings(),
      startSharedMeetingEntry({
        isReady: () => !locked && navigation.isReady(),
        navigate: (name: string) => navigation.navigate(name),
        hasRoute: () => pro,
      }),
    );
    return {
      view,
      /** The person unlocks the app: its screens come up. */
      unlock: () =>
        rtl.act(async () => {
          locked = false;
          openPendingSharedMeeting();
        }),
      goTo: (name: string) => rtl.act(async () => navigation.navigate(name)),
      back: () => rtl.act(async () => navigation.goBack()),
      open: (url: string) => rtl.act(async () => handOver({ url })),
      params: () => JSON.stringify(navigation.getRootState()),
    };
  }
  type App = ReturnType<typeof openApp>;

  const press = async (app: App, id: string) => {
    const target = await app.view.findByTestId(id);
    await rtl.act(async () => {
      rtl.fireEvent.press(target);
    });
  };
  /** Paste a link in Meetings and add it. */
  const paste = async (app: App, link: string) => {
    await app.goTo('Meetings');
    await press(app, 'meetings-add-shared');
    rtl.fireEvent.changeText(await app.view.findByTestId('shared-meeting-link'), link);
    await press(app, 'shared-meeting-add');
  };
  const recordings = () => disk.listFiles(FOLDER);
  const savedRecording = async (): Promise<boolean> => {
    const [path] = recordings();
    const base64 = await disk.module.readFile(path.startsWith('/') ? path : `${FOLDER}/${path}`, 'base64');
    return Buffer.from(base64, 'base64').equals(Buffer.from(RECORDING));
  };
  const rows = (app: App) => app.view.queryAllByTestId(/^meeting-[0-9a-f-]{36}$/);

  it('offers a link the system hands over, fetches nothing before the person agrees, then has the whole meeting', async () => {
    const link = await net.share();
    const key = link.split('#')[1];
    const app = openApp();
    await app.open(appLink(link));

    expect(await app.view.findByText('Someone shared a meeting with you')).toBeTruthy();
    expect(net.requests).toEqual([]);
    expect(app.params()).not.toContain(key);

    await press(app, 'shared-meeting-add');
    await app.view.findByTestId('meeting-screen');
    expect(app.view.getByTestId('meeting-when')).toHaveTextContent(/10:30.*58 min · Shared by Priya$/);
    expect(app.view.getByTestId('meeting-summary')).toHaveTextContent('One price for teams.');
    expect(app.view.getByTestId('meeting-people')).toHaveTextContent('Priya, Sam');
    expect(app.view.getByTestId('meeting-actions')).toHaveTextContent(/Write to the first customers.*Sam · due .*11/);
    // "You" in it was the sender.
    expect(app.view.getByTestId('meeting-transcript')).toHaveTextContent(/Priya.*0:00.*Shall we drop the zebra plan\?.*Sam.*1:00:05.*Yes, one price\./);

    const player = await app.view.findByTestId('shared-recording');
    expect(player.props.paused).toBe(true);
    expect(await savedRecording()).toBe(true);
    expect(net.opens).toBe(1);
    expect(net.requests.join('\n')).not.toContain(key);

    // A time in the words plays the recording from there.
    await press(app, 'meeting-play-3605');
    expect(app.view.getByTestId('shared-recording').props.paused).toBe(false);
  });

  it('turned down, the link is not opened and is not offered again', async () => {
    const link = await net.share();
    const app = openApp();
    await app.open(appLink(link));
    rtl.fireEvent.press(await app.view.findByText('Not now'));
    await rtl.waitFor(() => expect(app.view.queryByTestId('shared-meeting-add')).toBeNull());
    await app.back();
    await app.goTo('Meetings');
    expect(app.view.queryByTestId('shared-meeting-add')).toBeNull();
    expect(net.requests).toEqual([]);
  });

  it('without Pro, a link opens the page about Pro and nothing is fetched', async () => {
    const app = openApp({ pro: false });
    await app.open(appLink(await net.share()));
    expect(await app.view.findByTestId('route-ProDetail')).toBeTruthy();
    expect(net.requests).toEqual([]);
  });

  it('a link that arrives while the app is locked opens once it is unlocked, and only then', async () => {
    const app = openApp({ locked: true });
    await app.open(appLink(await net.share()));
    expect(app.view.queryByTestId('route-Home')).toBeTruthy();
    await app.unlock();
    expect(app.params()).toContain('Meetings');
    await app.goTo('Home');
    await app.unlock();
    expect(JSON.parse(app.params()).routes.at(-1).name).toBe('Home');
  });

  it('the same link twice opens the meeting that is here and uses no open', async () => {
    const link = await net.share();
    const app = openApp();
    await paste(app, link);
    await app.view.findByTestId('shared-recording');
    await app.back();
    await app.open(appLink(link));
    await press(app, 'shared-meeting-add');
    await app.view.findByTestId('meeting-screen');
    await app.back();
    expect(rows(app)).toHaveLength(1);
    expect(net.opens).toBe(1);
    expect(recordings()).toHaveLength(1);
  });

  it('asks for the passphrase, says when it is wrong, and a wrong one costs no open', async () => {
    const link = await net.share({}, { passphrase: 'k7mq-x9ta' });
    const app = openApp();
    await paste(app, link);
    rtl.fireEvent.changeText(await app.view.findByTestId('shared-meeting-passphrase'), 'nope');
    await press(app, 'shared-meeting-add');
    expect(await app.view.findByTestId('shared-meeting-error')).toHaveTextContent(/passphrase doesn't open it/);
    rtl.fireEvent.changeText(app.view.getByTestId('shared-meeting-passphrase'), 'k7mq-x9ta');
    await press(app, 'shared-meeting-add');
    expect(await app.view.findByTestId('meeting-screen')).toBeTruthy();
    expect(net.opens).toBe(1);
  });

  it('says what is wrong with a link that is used up, is no meeting link, or cannot be reached', async () => {
    const link = await net.share();
    net.useUp(link);
    const app = openApp();
    await paste(app, link);
    expect(await app.view.findByTestId('shared-meeting-error')).toHaveTextContent(/doesn't open any more/);

    rtl.fireEvent.changeText(app.view.getByTestId('shared-meeting-link'), 'https://example.com/m/');
    await press(app, 'shared-meeting-add');
    expect(app.view.getByTestId('shared-meeting-error')).toHaveTextContent(/isn't a shared meeting link/);

    net.offline = true;
    rtl.fireEvent.changeText(app.view.getByTestId('shared-meeting-link'), await (async () => link)());
    await press(app, 'shared-meeting-add');
    expect(app.view.getByTestId('shared-meeting-error')).toHaveTextContent(/No connection/);
    expect(recordings()).toEqual([]);
  });

  it('a dropped line keeps the words; coming back to the app carries on where it stopped', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const link = await net.share();
      net.line = 1;
      const app = openApp();
      await paste(app, link);
      // The importer waits between its tries.
      for (let i = 0; i < 8; i++) await rtl.act(async () => {
          await jest.advanceTimersByTimeAsync(5000);
        });
      expect(app.view.getByTestId('shared-recording-problem')).toHaveTextContent(/connection dropped/);
      expect(app.view.getByTestId('meeting-transcript')).toHaveTextContent(/zebra/);
      const took = net.pieces.length;
      net.line = Infinity;
      await rtl.act(async () => {
        appState('active');
        await jest.advanceTimersByTimeAsync(1000);
      });
      await app.view.findByTestId('shared-recording');
      expect(net.pieces.length - took).toBe(2);
      expect(await savedRecording()).toBe(true);
      expect(net.opens).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a phone without room says so before the download and during it, and Try again finishes', async () => {
    const link = await net.share();
    disk.setFreeBytes(1000);
    const app = openApp();
    await paste(app, link);
    expect(await app.view.findByTestId('shared-recording-problem')).toHaveTextContent(/isn't room for the recording/);
    expect(net.pieces).toEqual([]);

    disk.setFreeBytes(1e12);
    net.diskFull = true;
    await press(app, 'shared-recording-retry');
    await rtl.waitFor(() => expect(net.pieces.length).toBeGreaterThan(0));
    expect(await app.view.findByTestId('shared-recording-problem')).toHaveTextContent(/isn't room for the recording/);

    net.diskFull = false;
    await press(app, 'shared-recording-retry');
    await app.view.findByTestId('shared-recording');
    expect(await savedRecording()).toBe(true);
  });

  it('shows the recording coming in while the meeting can be read, and deleting takes both away', async () => {
    let release = (): void => undefined;
    const link = await net.share();
    net.hold = new Promise(resolve => {
      release = resolve;
    });
    const app = openApp();
    await paste(app, link);
    expect(await app.view.findByTestId('shared-recording-coming')).toHaveTextContent(/Getting the video, 0% of/);
    expect(app.view.getByTestId('meeting-transcript')).toHaveTextContent(/zebra/);

    await press(app, 'meeting-delete');
    const answers = await app.view.findAllByText('Delete');
    await rtl.act(async () => {
      rtl.fireEvent.press(answers.at(-1)!);
      release();
    });
    await app.view.findByTestId('meetings-empty');
    await rtl.waitFor(() => expect(recordings()).toEqual([]));
  });

  it('search finds a shared meeting by who shared it, and its words', async () => {
    const app = openApp();
    await paste(app, await net.share());
    await app.view.findByTestId('shared-recording');
    await app.back();
    rtl.fireEvent.changeText(await app.view.findByTestId('meetings-search'), 'priya');
    await rtl.waitFor(() => expect(rows(app)).toHaveLength(1));
    expect(rows(app)[0]).toHaveTextContent(/Shared by Priya/);
    // Sync has not started: the words are searched where this phone keeps them.
    const { meetingsMatching } = require('../../../pro/memory/meetingStore');
    expect(meetingsMatching('zebra plan')).toHaveLength(1);
  });

  describe('with your other devices', () => {
    const service = () => require('../../../pro/sync/stateSyncService').stateSyncService;
    const logged = (): { entity_id: string; fields: string }[] =>
      require('../../../pro/sync/opStoreDriver').opStoreDriver.all(
        "SELECT entity_id, fields FROM sync_ops WHERE entity = 'meeting' AND kind = 'put'",
      );
    const startSync = async () => {
      await service().start();
      await service().whenReady();
      stops.push(() => service().stop());
    };

    it('they are told who shared it and what was agreed, never the link or a key', async () => {
      await startSync();
      const link = await net.share();
      const app = openApp();
      await paste(app, link);
      await app.view.findByTestId('shared-recording');
      const [op] = logged();
      expect(op.fields).toContain('zebra');
      const info = JSON.parse(JSON.parse(op.fields).shared_info);
      expect(info).toMatchObject({ from: 'Priya', people: MEETING.people, actions: MEETING.actions });
      expect(op.fields).not.toContain(link.split('#')[1]);
      expect(op.fields).not.toContain('"key"');
    });

    it('a meeting added before Sync was ready reaches them once it is', async () => {
      const app = openApp();
      await paste(app, await net.share());
      await app.view.findByTestId('shared-recording');
      await rtl.act(startSync);
      expect(logged()).toHaveLength(1);
    });

    it('a meeting added on the computer says who shared it, also after an older computer sends it back', async () => {
      const { MobileStateMaterializer } = require('../../../pro/sync/mobileStateMaterializer');
      const { sharedMeetingFields, readMeetingLink } = require('@offgrid/sync');
      const link = await net.share();
      const shareId = readMeetingLink(link).id;
      const fields = sharedMeetingFields(shareId, MEETING, { from: 'Priya', sharedAt: 1, people: MEETING.people });
      const id = '11111111-2222-4333-8444-555555555555';
      const computer = { originDeviceId: 'mac', originDeviceName: 'Studio Mac' };
      const app = openApp();
      const arrive = (sent: Record<string, unknown>) =>
        rtl.act(async () => new MobileStateMaterializer().put('meeting', id, sent, computer));
      await arrive(fields);
      const { shared_info: _, ...old } = fields;
      await arrive({ ...old, title: '[test] Pricing, final' });
      await app.goTo('Meetings');
      await press(app, `meeting-${id}`);
      expect(await app.view.findByTestId('meeting-when')).toHaveTextContent(/Shared by Priya$/);
      expect(app.view.queryByText(/Studio Mac/)).toBeNull();
      expect(app.view.queryByTestId('meeting-delete')).toBeNull();

      // Its link opened here too: the same meeting, which now has its recording.
      await app.back();
      await paste(app, link);
      await app.view.findByTestId('shared-recording');
      await app.back();
      expect(rows(app)).toHaveLength(1);
    });
  });
});
