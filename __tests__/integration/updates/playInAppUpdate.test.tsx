/**
 * Google Play builds take a new store release from inside the app, through the real service, the
 * real sheet and the real store. Faked only at the device boundary: Play's In-App Updates, as the
 * PlayUpdate native module reports it (availability, priority, download events, the restart).
 *
 * Play does the download and the install: the Play build never installs an APK itself.
 */
import React from 'react';
import { NativeModules } from 'react-native';
import { GB, installNativeBoundary, requireRTL, type NativeBoundary } from '../../harness/nativeBoundary';

jest.setTimeout(120_000);

type Info = {
  packageName: string; installer: string | null; availability: string; downloaded: boolean;
  versionCode: number; priority: number; flexibleAllowed: boolean; immediateAllowed: boolean;
};

interface World {
  boundary: NativeBoundary;
  started: string[];
  completes: () => number;
  play: typeof import('../../../src/services/appUpdates/playUpdate');
  updates: typeof import('../../../src/services/appUpdates/selfUpdate');
  playSays: (status: string) => void;
  info: Info;
}

function world(over: Partial<Info> & { native?: boolean; infoFails?: boolean; startFails?: boolean; startRefused?: boolean; completeFails?: boolean } = {}): World {
  const boundary = installNativeBoundary({ ram: { platform: 'android', totalBytes: 8 * GB, availBytes: 6 * GB } });
  const info: Info = {
    packageName: 'ai.offgridmobile', installer: 'com.android.vending', availability: 'available', downloaded: false,
    versionCode: 1796400000, priority: 0, flexibleAllowed: true, immediateAllowed: true, ...over,
  };
  const started: string[] = [];
  let completes = 0;
  if (over.native !== false) {
    NativeModules.PlayUpdate = {
      getInfo: jest.fn(async () => {
        if (over.infoFails) throw new Error('Play services missing');
        return { ...info };
      }),
      start: jest.fn(async (type: string) => {
        if (over.startFails) throw new Error('no activity');
        if (over.startRefused) return false;
        started.push(type);
        return true;
      }),
      complete: jest.fn(async () => {
        if (over.completeFails) throw new Error('install failed');
        completes += 1;
        return null;
      }),
      addListener: jest.fn(),
      removeListeners: jest.fn(),
    };
  }
  return {
    boundary, started, info,
    completes: () => completes,
    play: require('../../../src/services/appUpdates/playUpdate'),
    updates: require('../../../src/services/appUpdates/selfUpdate'),
    playSays: status => boundary.litertEvents.emit('PlayUpdateStatus', { status, bytes: 1, total: 1 }),
  };
}

afterEach(() => {
  delete NativeModules.PlayUpdate;
});

it('a new Play release downloads in the background, then one tap restarts into it', async () => {
  const w = world();
  const stop = w.play.startPlayUpdates();
  const { render, fireEvent, waitFor } = requireRTL();
  const { AppUpdateSheet } = require('../../../src/components/AppUpdateSheet');
  const screen = render(<AppUpdateSheet />);
  await waitFor(() => expect(w.started).toEqual(['flexible']));
  w.playSays('downloading');
  expect(screen.queryByText('A new version of Off Grid AI is ready')).toBeNull();
  w.playSays('downloaded');
  await waitFor(() => expect(screen.getByText(/Google Play has downloaded it/)).toBeTruthy());
  fireEvent.press(screen.getByText('Restart'));
  await waitFor(() => expect(w.completes()).toBe(1));
  stop();
});

it('a release Play marks urgent (priority 4+) takes the screen until it is installed', async () => {
  const w = world({ priority: 4 });
  expect(await w.play.checkPlayUpdate()).toBe('started');
  expect(w.started).toEqual(['immediate']);
});

it('an urgent update left half way resumes', async () => {
  const w = world({ availability: 'inProgress', priority: 4 });
  expect(await w.play.checkPlayUpdate()).toBe('started');
  expect(w.started).toEqual(['immediate']);
});

it('an urgent update left for another app resumes on coming back; a background download does not', async () => {
  const w = world({ availability: 'none' });
  const stop = w.play.startPlayUpdates();
  const { waitFor } = requireRTL();
  await waitFor(() => expect(NativeModules.PlayUpdate.getInfo).toHaveBeenCalledTimes(1));
  w.info.availability = 'inProgress';
  w.boundary.emitAppStateChange('active');
  await waitFor(() => expect(NativeModules.PlayUpdate.getInfo).toHaveBeenCalledTimes(2));
  expect(w.started).toEqual([]);
  w.info.priority = 4;
  w.boundary.emitAppStateChange('active');
  await waitFor(() => expect(w.started).toEqual(['immediate']));
  stop();
});

it('an update flow Play does not start is a failure, not started', async () => {
  const w = world({ startRefused: true });
  expect(await w.play.checkPlayUpdate()).toBe('failed');
});

it('an update downloaded in an earlier session asks to restart at once', async () => {
  const w = world({ downloaded: true });
  expect(await w.play.checkPlayUpdate()).toBe('ready');
  expect(w.updates.useAppUpdateStore.getState().ready).toEqual({ source: 'play', versionName: null, versionCode: 1796400000, path: null });
  expect(await w.updates.installAppUpdate()).toBe('installing');
  expect(w.completes()).toBe(1);
});

it.each([
  ['no newer release', { availability: 'none' }],
  ['Play allows neither flow', { flexibleAllowed: false, immediateAllowed: false }],
  ['an urgent release Play only lets download in the background', { priority: 5, immediateAllowed: false, flexibleAllowed: false }],
  ['a half-way update Play no longer allows to resume', { availability: 'inProgress', priority: 4, immediateAllowed: false }],
  ['a half-way background download, which Play carries on by itself', { availability: 'inProgress' }],
])('%s: current, and nothing starts', async (_case, over) => {
  const w = world(over as Partial<Info>);
  expect(await w.play.checkPlayUpdate()).toBe('current');
  expect(w.started).toEqual([]);
});

it.each([
  ['the website and GitHub build', { installer: 'com.google.android.packageinstaller' }],
  ['the website APK under the other package', { packageName: 'co.getoffgridai', installer: 'com.google.android.packageinstaller' }],
  ['an install another store made', { installer: 'com.sec.android.app.samsungapps' }],
  ['an install with no recorded installer', { installer: null }],
])('%s is not a Play install, so Play is not asked', async (_case, over) => {
  const w = world(over);
  expect(await w.play.checkPlayUpdate()).toBe('off');
  expect(w.started).toEqual([]);
});

it('a build without the Play module (iOS has none) does nothing', async () => {
  const w = world({ native: false });
  expect(await w.play.checkPlayUpdate()).toBe('off');
  expect(await w.play.completePlayUpdate()).toBe(false);
  w.play.startPlayUpdates()();
});

it('when Play cannot answer or cannot start, the running version stays', async () => {
  expect(await world({ infoFails: true }).play.checkPlayUpdate()).toBe('failed');
  expect(await world({ startFails: true }).play.checkPlayUpdate()).toBe('failed');
});

it('a download Play reports failed or one whose details are gone is handled', async () => {
  const w = world({ availability: 'none' });
  const stop = w.play.startPlayUpdates();
  w.playSays('failed');
  expect(w.updates.useAppUpdateStore.getState().ready).toBeNull();
  (NativeModules.PlayUpdate.getInfo as jest.Mock).mockRejectedValueOnce(new Error('gone'));
  w.playSays('downloaded');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(w.updates.useAppUpdateStore.getState().ready).toMatchObject({ source: 'play', versionCode: 0 });
  stop();
});

it('a restart Play refuses says so and leaves Restart to try again', async () => {
  const w = world({ downloaded: true, completeFails: true });
  await w.play.checkPlayUpdate();
  expect(await w.updates.installAppUpdate()).toBe('failed');
  expect(w.updates.useAppUpdateStore.getState()).toMatchObject({ installing: false, error: 'The update did not install. Try again.' });
});
