/**
 * The phone Assistant opens a new chat ready to talk: voice mode on when a voice is ready here or
 * on your computer, typing when there is none. It never listens on its own.
 *
 * Ours runs for real: the voice store, its Kokoro engine and bridge (harness/speechDevice), the remote
 * server store and React Navigation. Faked: the device's speech runtime, audio output and RAM.
 */
import React from 'react';
import { launchSpeech, type SpeechApp, type SpeechLaunchOptions } from '../../harness/speechDevice';
import { withNavigatorRoutes } from '../../harness/realNavigation';

jest.unmock('@react-navigation/native');

let app: SpeechApp | undefined;

async function launch(options: SpeechLaunchOptions = {}): Promise<SpeechApp> {
  app = await launchSpeech(options);
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** The Assistant's start, from the same module graph the launched voice stack uses. */
const startVoiceAssistant = (): boolean =>
  (require('@offgrid/pro/audio/assistant/startAssistant') as typeof import('../../../pro/audio/assistant/startAssistant'))
    .startVoiceAssistant();

/** A voice model on your computer, made the active voice server (as the Remote Servers screen does). */
function computerVoice(a: SpeechApp): void {
  const { useRemoteServerStore } = require('@offgrid/core/stores/remoteServerStore') as
    typeof import('../../../src/stores/remoteServerStore');
  a.rtl.act(() => {
    const remote = useRemoteServerStore.getState();
    const id = remote.addServer({
      name: 'Desktop',
      endpoint: 'http://192.168.1.10:7878',
      providerType: 'openai-compatible',
      mediaModels: { voice: 'kokoro' },
    });
    remote.setActiveRemoteMediaServerId('voice', id);
  });
}

describe('the phone Assistant', () => {
  it('turns voice on and starts the voice on this phone when one is downloaded', async () => {
    const a = await launch();
    await a.rtl.act(async () => { await a.store().releaseEngine(); });
    await a.rtl.waitFor(() => expect(a.store().isReady).toBe(false));

    let started = false;
    await a.rtl.act(async () => { started = startVoiceAssistant(); });

    expect(started).toBe(true);
    expect(a.store().settings.interfaceMode).toBe('audio');
    await a.rtl.waitFor(() => expect(a.store().isReady).toBe(true));
    expect(a.runtime.loaded()).toEqual(['af_heart']);
  });

  it('uses the voice already loaded', async () => {
    const a = await launch();
    expect(a.store().isReady).toBe(true);
    let started = false;
    await a.rtl.act(async () => { started = startVoiceAssistant(); });
    expect(started).toBe(true);
    expect(a.store().settings.interfaceMode).toBe('audio');
  });

  it("uses your computer's voice without starting one here", async () => {
    const a = await launch({ download: false });
    computerVoice(a);

    let started = false;
    await a.rtl.act(async () => { started = startVoiceAssistant(); });
    await a.settle();

    expect(started).toBe(true);
    expect(a.store().settings.interfaceMode).toBe('audio');
    expect(a.runtime.loaded()).toEqual([]);
    expect(a.store().isReady).toBe(false);
  });

  it('opens for typing when there is no voice yet', async () => {
    const a = await launch({ download: false });
    let started = true;
    await a.rtl.act(async () => { started = startVoiceAssistant(); });
    expect(started).toBe(false);
    expect(a.store().settings.interfaceMode).toBe('chat');
  });

  it('its route opens a new chat in its place', async () => {
    const a = await launch();
    const { AssistantScreen } = require('@offgrid/pro/audio/assistant/AssistantScreen') as
      typeof import('../../../pro/audio/assistant/AssistantScreen');
    const screen = a.rtl.render(withNavigatorRoutes(<AssistantScreen />, { destinations: ['Chat'] }));

    await screen.findByTestId('route-Chat');
    expect(screen.queryByTestId('assistant-screen')).toBeNull();
    expect(a.store().settings.interfaceMode).toBe('audio');
    screen.unmount();
  });
});
