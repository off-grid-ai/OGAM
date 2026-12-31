/**
 * The Kokoro voice, from the voice screens' side: what counts as downloaded, what a failed or doubled download leaves
 * behind, changing the voice, and speech whose model has left memory.
 *
 * Real: the engine and OGAI-E's SDK. Faked, because they are the phone (harness/speechDevice): ExecuTorch's file cache,
 * its speech runtime and the audio output.
 */
import { installNativeBoundary } from '../../harness/nativeBoundary';
import { installKokoroResourceBoundary } from '../../harness/kokoroResourceBoundary';
import { installAudioOutput, installSpeechRuntime, SAMPLE_RATE, type AudioOutput, type SpeechRuntime } from '../../harness/speechDevice';

type Engine = InstanceType<typeof import('../../../pro/audio/engine/tts/engines/kokoro/KokoroEngine').KokoroEngine>;

let cache: ReturnType<typeof installKokoroResourceBoundary>;
let runtime: SpeechRuntime;
let output: AudioOutput;
let engine: Engine;

const newEngine = (): Engine =>
  new (require('../../../pro/audio/engine/tts/engines/kokoro/KokoroEngine').KokoroEngine)();
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve));
};
const status = async () => (await engine.checkAssetStatus())[0];
/** The error events the voice screens would show. */
const errors = () => {
  const seen: string[] = [];
  engine.on('error', ({ code, message }) => seen.push(`${code}: ${message}`));
  return seen;
};

beforeEach(() => {
  installNativeBoundary({ fs: true });
  cache = installKokoroResourceBoundary();
  output = installAudioOutput();
  runtime = installSpeechRuntime({ silent: true });
  engine = newEngine();
});

describe('what counts as downloaded', () => {
  it('nothing, on a new phone', async () => {
    expect(await status()).toMatchObject({ status: 'not-downloaded', progress: 0 });
    expect(engine.isFullyDownloaded()).toBe(false);
  });

  it('a finished download, also after the voice leaves memory', async () => {
    await engine.downloadAssets();
    expect(await status()).toMatchObject({ status: 'downloaded', progress: 1 });
    await engine.initialize();
    await engine.release();
    expect(engine.getPhase()).toBe('idle');
    expect(await status()).toMatchObject({ status: 'downloaded' });
  });

  it('a voice downloaded before this version, from the same files, with no new download', async () => {
    cache.seedVoice();
    cache.failFetch(new Error('offline'));
    // The app opens: the saved flag, then the files.
    engine.hydrateDownloaded(true);
    expect(await status()).toMatchObject({ status: 'downloaded' });
    await engine.initialize();
    expect(engine.getPhase()).toBe('ready');
    expect(runtime.loaded()).toEqual(['af_heart']);
  });

  it('files that are here, even when nothing was saved about them', async () => {
    cache.seedVoice();
    await engine.initialize();
    expect(engine.getPhase()).toBe('ready');
  });

  it('not the saved flag alone, when the files are gone', async () => {
    engine.hydrateDownloaded(true);
    expect(await status()).toMatchObject({ status: 'not-downloaded', progress: 0 });
  });

  it('the saved flag, when the folder cannot be read', async () => {
    engine.hydrateDownloaded(true);
    cache.failReads(new Error('no access'));
    expect(await status()).toMatchObject({ status: 'downloaded' });
  });

  it('not a download that is still running, with only one file missing, and its progress is the real one', async () => {
    await engine.downloadAssets();
    cache.files.delete([...cache.files].find(file => file.endsWith('lexicon.json'))!);
    const finish = cache.holdNext(0.42);
    const download = engine.downloadAssets();
    await settle();
    expect(await status()).toMatchObject({ status: 'downloading', progress: 0.42 });
    expect(engine.isFullyDownloaded()).toBe(false);
    finish();
    await download;
    expect(await status()).toMatchObject({ status: 'downloaded', progress: 1 });
  });

  it('nothing, once it is deleted', async () => {
    await engine.downloadAssets();
    await engine.initialize();
    await engine.deleteAssets();
    expect(runtime.loaded()).toEqual([]);
    expect(await status()).toMatchObject({ status: 'not-downloaded', progress: 0 });
  });
});

describe('a download that fails', () => {
  it('says why, stays not downloaded, and works on the next try', async () => {
    const seen = errors();
    cache.failFetch(new Error('offline'));
    await expect(engine.downloadAssets()).rejects.toThrow('offline');
    expect(engine.getPhase()).toBe('error');
    expect(seen).toEqual([expect.stringMatching(/^KOKORO_DOWNLOAD: .*offline/)]);
    expect(engine.isFullyDownloaded()).toBe(false);

    cache.failFetch();
    await engine.downloadAssets();
    expect(engine.getPhase()).toBe('idle');
    expect(engine.isFullyDownloaded()).toBe(true);
  });

  it('never starts from loading: a voice that is not here is the person\'s to download', async () => {
    await expect(engine.initialize()).rejects.toThrow(/Download the Kokoro voice first/);
    expect(cache.files.size).toBe(0);
  });
});

describe('changing the voice', () => {
  beforeEach(async () => {
    await engine.downloadAssets();
    await engine.initialize();
  });

  it('downloads what the new voice needs, loads it, and speaks with it', async () => {
    const changed = jest.fn();
    engine.on('voiceChanged', changed);
    await engine.setVoice('am_michael');
    expect(engine.getActiveVoice()?.id).toBe('am_michael');
    expect(changed).toHaveBeenCalledWith('am_michael');
    expect(runtime.loaded()).toEqual(['am_michael']);
    await engine.speak('Hello.');
    expect(runtime.spoken).toEqual([{ voice: 'am_michael', text: 'Hello.' }]);
  });

  it('keeps the last working voice when that fails', async () => {
    const changed = jest.fn();
    engine.on('voiceChanged', changed);
    cache.failFetch(new Error('offline'));
    await expect(engine.setVoice('am_santa')).rejects.toThrow('offline');
    expect(engine.getActiveVoice()?.id).toBe('af_heart');
    expect(changed).not.toHaveBeenCalled();
    cache.failFetch();
    await engine.speak('Hello.');
    expect(runtime.spoken).toEqual([{ voice: 'af_heart', text: 'Hello.' }]);
  });

  it('refuses a voice nobody has', async () => {
    await expect(engine.setVoice('not_a_voice')).rejects.toThrow(/unknown kokoro voice/i);
    expect(engine.getActiveVoice()?.id).toBe('af_heart');
  });
});

describe('speech', () => {
  beforeEach(() => engine.downloadAssets());

  it('loads the voice again when it had left to make room', async () => {
    await engine.initialize();
    await engine.release();
    expect(runtime.loaded()).toEqual([]);
    await engine.speak('Still here.');
    expect(runtime.spoken).toEqual([{ voice: 'af_heart', text: 'Still here.' }]);
    expect(engine.getPhase()).toBe('ready');
  });

  it('does not start once it was stopped while the voice loaded', async () => {
    runtime.holdLoad();
    const speaking = engine.speak('Too late.');
    await settle();
    engine.stop();
    runtime.finishLoad();
    await speaking;
    expect(runtime.spoken).toEqual([]);
  });

  it('says what went wrong, and is ready for the next reply', async () => {
    const seen = errors();
    runtime.reply(new Error('model gave up'));
    await expect(engine.speak('Hello.')).rejects.toThrow(/model gave up/);
    expect(seen).toEqual([expect.stringMatching(/^VOICE_SPEAK: .*model gave up/)]);
    await engine.speak('Again.');
    expect(runtime.spoken.at(-1)).toEqual({ voice: 'af_heart', text: 'Again.' });
  });

  it('pauses, goes on and changes speed on the sound that is playing', async () => {
    runtime.reply({ seconds: 2 });
    const speaking = engine.speak('One long sentence.');
    await settle();
    const [sound] = output.sounding();
    engine.pause();
    expect(engine.getPhase()).toBe('paused');
    output.play(5);
    expect(sound.played).toBe(0);
    engine.resume();
    engine.setSpeed(2);
    await settle();
    expect(engine.getPhase()).toBe('processing');
    output.play(1);
    await speaking;
    expect(engine.getPhase()).toBe('ready');
  });

  it('lets go of the speaker after the last word, so nothing keeps the phone\'s audio running', async () => {
    runtime.reply({ seconds: 1 }, { seconds: 1 }, { seconds: 1 });
    const ends: number[] = [];
    engine.on('audioChunk', ({ isFinal, sampleRate }) => { if (isFinal) ends.push(sampleRate); });
    const both = [engine.speak('One.'), engine.speak('Two.', { enqueue: true })];
    await settle();
    output.play(1);
    await settle();
    // The second text goes on, on the same output.
    expect(output.contexts.map(({ state }) => state)).toEqual(['running']);
    expect(output.sounding()).toHaveLength(1);
    output.play(1);
    await Promise.all(both);
    expect(output.contexts.map(({ state }) => state)).toEqual(['closed']);
    expect(ends).toEqual([SAMPLE_RATE, SAMPLE_RATE]);

    const next = engine.speak('Three.');
    await settle();
    expect(output.contexts.map(({ state }) => state)).toEqual(['closed', 'running']);
    expect(output.sounding()).toHaveLength(1);
    output.play(1);
    await next;
    expect(output.contexts.map(({ state }) => state)).toEqual(['closed', 'closed']);
  });

  it('lets go of the speaker when it is stopped, and speaks again', async () => {
    runtime.reply({ seconds: 5 }, { seconds: 1 });
    const stopped = engine.speak('A long reply.');
    await settle();
    engine.stop();
    await stopped;
    expect(output.contexts.map(({ state }) => state)).toEqual(['closed']);
    const next = engine.speak('Again.');
    await settle();
    expect(output.sounding()).toHaveLength(1);
    output.play(1);
    await next;
    expect(engine.getPhase()).toBe('ready');
  });

  it('gives a film or another device the samples, and plays nothing', async () => {
    runtime.reply({ seconds: 0.5 });
    const { samples, sampleRate } = await engine.synthesizeSamples('For the film.');
    expect(samples.length / sampleRate).toBeCloseTo(0.5);
    expect(output.sources).toEqual([]);
  });

  it('does not save speech to a file', async () => {
    await expect(engine.generateAndSave('a', 'b', 'c')).rejects.toThrow(/does not save/);
  });
});

it.each([
  ['android', 25, false],
  ['android', 26, true],
  ['ios', '16.7', false],
  ['ios', '17.0', true],
])('on %s %s: offered is %s', (os, version, offered) => {
  const { Platform } = require('react-native');
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
  expect(engine.isSupported()).toBe(offered);
});
