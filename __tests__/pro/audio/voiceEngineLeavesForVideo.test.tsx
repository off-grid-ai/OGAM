/**
 * The voice engine loads by itself when the app opens. It was never counted as loaded, so nothing could unload it:
 * after a chat and a picture, a video was refused at 4595 MB free of the 4734 it needs, and Retry was refused too
 * (iPhone 17 Pro Max, 29 Dec 2026). A video unloads every model first, so the voice engine has to be one of them.
 *
 * The phone is the boundary: its memory, and the executorch runtime, which holds its memory while it is mounted.
 */
import { installNativeBoundary, GB, MB, requireRTL, type NativeBoundary } from '../../harness/nativeBoundary';

const VOICE_MB = 320;
const VIDEO = { key: 'video', type: 'video' as const, modelId: 'wan', sizeMB: 4670, dirtyMemory: true, runsAlone: true };
let boundary: NativeBoundary;
let rtl: ReturnType<typeof requireRTL>;
let mounted = false;
/** Free memory with the voice engine unloaded; the runtime takes its share while mounted. */
let freeWithoutVoiceMB = 0;

const phone = () => boundary.setRam({
  platform: 'ios', totalBytes: 12 * GB, availBytes: (freeWithoutVoiceMB - (mounted ? VOICE_MB : 0)) * MB,
});
const memory = () => require('../../../src/services/modelResidency').modelResidencyManager as typeof import('../../../src/services/modelResidency').modelResidencyManager;
const voice = () => require('@offgrid/pro/audio/ttsStore').useTTSStore;

async function openApp(freeMB: number) {
  freeWithoutVoiceMB = freeMB;
  boundary = installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: freeMB * MB } });
  rtl = requireRTL();
  const React = require('react');
  const executorch = require('react-native-executorch/legacy');
  executorch.initExecutorch ??= () => undefined;
  executorch.useTextToSpeech.mockImplementation(() => {
    React.useEffect(() => { mounted = true; phone(); return () => { mounted = false; phone(); }; }, []);
    return { isReady: true, downloadProgress: 1, error: null, stream: async () => undefined, streamStop: () => undefined };
  });
  const store = voice();
  await store.getState().setEngine('kokoro');
  // What a finished voice download leaves behind.
  await store.getState().updateSettings({ modelDownloaded: { kokoro: true } });
  const { EngineBridge } = require('@offgrid/pro/audio/ui/EngineBridge');
  rtl.render(React.createElement(EngineBridge));
  await rtl.waitFor(() => expect(store.getState().isReady).toBe(true));
  expect(mounted).toBe(true);
}

/** The video asks for room, exactly as a clip does. Not inside act(), which holds the unmount back until it ends. */
const videoAsksForRoom = () => outsideAct(() => memory().makeRoomFor(VIDEO));

async function outsideAct<T>(run: () => Promise<T>): Promise<T> {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try { return await run(); } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
}

afterEach(() => { rtl?.cleanup(); mounted = false; });

it('a video that only misses the memory the voice engine holds gets it', async () => {
  await openApp(4595 + VOICE_MB);
  const room = await videoAsksForRoom();
  expect(room.fits).toBe(true);
  expect(mounted).toBe(false);
});

it('the voice engine comes back when a reply is read aloud', async () => {
  await openApp(4595 + VOICE_MB);
  await videoAsksForRoom();
  await outsideAct(() => voice().getState().initializeEngine({ speak: true }));
  expect(mounted).toBe(true);
  expect(memory().isResident('tts')).toBe(true);
});

// On the iPhone the speaker went from every reply once a video had the voice's memory, until the app was opened again.
it('the speaker stays on a reply after the video, and a tap brings the voice back', async () => {
  await openApp(4595 + VOICE_MB);
  const React = require('react');
  const { TTSButton } = require('@offgrid/pro/audio/ui/TTSButton');
  const reply = rtl.render(React.createElement(TTSButton, { text: 'The Rhône.', messageId: 'reply' }));
  await videoAsksForRoom();
  await rtl.waitFor(() => expect(voice().getState().isReady).toBe(false));
  await outsideAct(async () => {
    rtl.fireEvent.press(reply.getByTestId('tts-button-reply'));
    await rtl.waitFor(() => expect(mounted).toBe(true));
  });
});

it('never takes the voice away while it is speaking', async () => {
  await openApp(4595 + VOICE_MB);
  rtl.act(() => { voice().setState({ playbackStatus: 'playing' }); });
  const room = await videoAsksForRoom();
  expect(room.fits).toBe(false);
  expect(mounted).toBe(true);
});

it('is not counted any more once it is gone', async () => {
  await openApp(6000);
  expect(memory().isResident('tts')).toBe(true);
  await outsideAct(() => voice().getState().releaseEngine());
  await rtl.waitFor(() => expect(mounted).toBe(false));
  expect(memory().isResident('tts')).toBe(false);
});
