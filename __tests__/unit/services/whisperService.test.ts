/**
 * Speech to text in the app, through the real OGAI-E package. Only the engine under it (whisper.rn), the file system and
 * the microphone are faked.
 */

import { Platform, PermissionsAndroid } from 'react-native';
import RNFS from 'react-native-fs';
import { whisperService } from '../../../src/services/whisperService';
import { audioSessionManager } from '../../../src/services/audioSessionManager';
import { audioRecorderService } from '../../../src/services/audioRecorderService';
import { AudioManager } from 'react-native-audio-api';

// The realtime permission path drives audioSessionManager, which calls these.
const mockSetAudioSessionOptions = AudioManager.setAudioSessionOptions as jest.Mock;
const mockSetAudioSessionActivity = AudioManager.setAudioSessionActivity as jest.Mock;

// The real audioRecorderService records through react-native-audio-api's AudioRecorder (faked in
// jest.setup), which writes the take to this file.
const RECORDED_FILE = '/mock/audio/input.wav';

// Downloads (the native downloader, the download store and its rows) are covered on the phone's fakes in
// transcriptionDownloads.test.ts.

// whisper.rn's realtime transcriber (faked in jest.setup): every live session the engine opened.
const sessions = (): any[] => require('whisper.rn/realtime-transcription/RealtimeTranscriber').__sessions;
const lastTranscriber = () => sessions()[sessions().length - 1];

const mockedRNFS = RNFS as jest.Mocked<typeof RNFS>;
const mockedInitWhisper: jest.Mock = require('whisper.rn').initWhisper;
const originalOS = Platform.OS;
const onPhone = (os: 'ios' | 'android') => Object.defineProperty(Platform, 'OS', { get: () => os });

const mockValidModelFile = () => {
  mockedRNFS.exists.mockResolvedValue(true);
  mockedRNFS.stat.mockResolvedValue({ size: 75 * 1024 * 1024, isFile: () => true } as any);
};

const waitUntil = async (check: () => boolean) => {
  for (let i = 0; i < 50 && !check(); i++) await new Promise(resolve => setImmediate(resolve));
  expect(check()).toBe(true);
};

/** A Whisper model in the engine. `transcribe` answers every recording. */
const engineModel = (transcript: string | Promise<{ result: string }> = 'transcribed text') => ({
  release: jest.fn(async () => {}),
  transcribe: jest.fn((_path: string, _options: Record<string, unknown>) => ({
    stop: jest.fn(async () => {}),
    promise: Promise.resolve(typeof transcript === 'string' ? { result: transcript } : transcript),
  })),
});

const loadContext = async (model = engineModel(), path = '/path/model.bin') => {
  mockedInitWhisper.mockResolvedValueOnce(model as any);
  await whisperService.loadModel(path);
  return model;
};

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const until = async (happened: () => boolean) => {
  for (let i = 0; i < 200 && !happened(); i++) await flush();
  expect(happened()).toBe(true);
};
/** The words of a stopped recording, once they arrive. */
const finalText = async (onResult: jest.Mock): Promise<string> => {
  const last = () => onResult.mock.calls.map(([result]) => result).find(({ isCapturing }) => !isCapturing);
  await until(() => last() !== undefined);
  return last().text;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

describe('WhisperService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    // Reset the audio-session owner's mode between tests. clearMocks wipes the activity mock's resolved value, so
    // re-establish the default (success).
    audioSessionManager._reset();
    mockSetAudioSessionActivity.mockResolvedValue(true);
  });

  afterEach(async () => {
    await whisperService.forceReset();
    await whisperService.unloadModel();
    onPhone(originalOS as 'ios');
  });

  describe('getModelsDir', () => {
    it('returns path under DocumentDirectoryPath', () => {
      expect(whisperService.getModelsDir()).toBe(
        '/mock/documents/whisper-models',
      );
    });
  });

  describe('getModelPath', () => {
    it('returns correct path for a model ID', () => {
      expect(whisperService.getModelPath('tiny.en')).toBe(
        '/mock/documents/whisper-models/ggml-tiny.en.bin',
      );
    });
  });

  describe('isModelDownloaded', () => {
    it('returns true when file exists', async () => {
      mockedRNFS.exists.mockResolvedValue(true);
      expect(await whisperService.isModelDownloaded('tiny.en')).toBe(true);
    });

    it('returns false when file does not exist', async () => {
      mockedRNFS.exists.mockResolvedValue(false);
      expect(await whisperService.isModelDownloaded('tiny.en')).toBe(false);
    });
  });

  describe('deleteModel', () => {
    it('deletes file when it exists', async () => {
      mockedRNFS.exists.mockResolvedValue(true);

      await whisperService.deleteModel('tiny.en');

      expect(RNFS.unlink).toHaveBeenCalledWith(
        '/mock/documents/whisper-models/ggml-tiny.en.bin',
      );
    });

    it('does nothing when file does not exist', async () => {
      mockedRNFS.exists.mockResolvedValue(false);

      await whisperService.deleteModel('tiny.en');

      expect(RNFS.unlink).not.toHaveBeenCalled();
    });
  });

  describe('validateModelFile', () => {
    it('throws when path is empty', async () => {
      await expect(whisperService.validateModelFile('')).rejects.toThrow(
        'empty or undefined',
      );
    });

    it('throws when file does not exist', async () => {
      mockedRNFS.exists.mockResolvedValue(false);

      await expect(
        whisperService.validateModelFile('/missing/model.bin'),
      ).rejects.toThrow('not found');
    });

    it('throws and deletes file when file is too small (corrupted)', async () => {
      mockedRNFS.exists.mockResolvedValue(true);
      mockedRNFS.stat.mockResolvedValue({
        size: 1000,
        isFile: () => true,
      } as any);
      mockedRNFS.unlink.mockResolvedValue(undefined as any);

      await expect(
        whisperService.validateModelFile('/path/model.bin'),
      ).rejects.toThrow('too small');
      expect(RNFS.unlink).toHaveBeenCalledWith('/path/model.bin');
    });

    it('passes for valid file with sufficient size', async () => {
      mockedRNFS.exists.mockResolvedValue(true);
      mockedRNFS.stat.mockResolvedValue({
        size: 75 * 1024 * 1024,
        isFile: () => true,
      } as any);

      await expect(
        whisperService.validateModelFile('/path/model.bin'),
      ).resolves.toBeUndefined();
    });
  });

  describe('loadModel', () => {
    beforeEach(mockValidModelFile);

    it('gives the engine the model file', async () => {
      await loadContext();

      expect(mockedInitWhisper).toHaveBeenCalledTimes(1);
      expect(mockedInitWhisper).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/path/model.bin' }));
      expect(whisperService.isModelLoaded()).toBe(true);
      expect(whisperService.getLoadedModelPath()).toBe('/path/model.bin');
    });

    it('names the chip on an iPhone, where Whisper runs on the GPU', async () => {
      onPhone('ios');
      await loadContext();
      expect(whisperService.getDevice()).toBe('metal');
    });

    it('frees one model before it loads another', async () => {
      const first = await loadContext(engineModel(), '/path/model1.bin');
      mockedInitWhisper.mockImplementationOnce(async () => {
        expect(first.release).toHaveBeenCalledTimes(1);
        return engineModel() as any;
      });
      await whisperService.loadModel('/path/model2.bin');

      expect(whisperService.getLoadedModelPath()).toBe('/path/model2.bin');
    });

    it('does not load the same model twice', async () => {
      await loadContext();
      await whisperService.loadModel('/path/model.bin');
      expect(mockedInitWhisper).toHaveBeenCalledTimes(1);
    });

    it('has no model when the engine could not load it', async () => {
      mockedInitWhisper.mockRejectedValueOnce(new Error('Load failed')).mockRejectedValueOnce(new Error('Load failed'));

      await expect(whisperService.loadModel('/bad/model.bin')).rejects.toThrow('Load failed');
      expect(whisperService.isModelLoaded()).toBe(false);
      expect(whisperService.getLoadedModelPath()).toBeNull();
    });

    it('never gives the engine a file that is missing: it would close the app', async () => {
      mockedRNFS.exists.mockResolvedValue(false);
      await expect(whisperService.loadModel('/missing/model.bin')).rejects.toThrow('not found');
      expect(mockedInitWhisper).not.toHaveBeenCalled();
    });

    it('never gives the engine a file that was cut off: it would close the app', async () => {
      mockedRNFS.stat.mockResolvedValue({ size: 500, isFile: () => true } as any);
      mockedRNFS.unlink.mockResolvedValue(undefined as any);
      await expect(whisperService.loadModel('/corrupted/model.bin')).rejects.toThrow('too small');
      expect(mockedInitWhisper).not.toHaveBeenCalled();
    });
  });

  describe('unloadModel', () => {
    it('frees the model', async () => {
      mockValidModelFile();
      const model = await loadContext();
      await whisperService.unloadModel();

      expect(model.release).toHaveBeenCalledTimes(1);
      expect(whisperService.isModelLoaded()).toBe(false);
      expect(whisperService.getLoadedModelPath()).toBeNull();
      expect(whisperService.getDevice()).toBeNull();
    });

    it('does nothing when no model is loaded', async () => {
      await whisperService.unloadModel();
      expect(whisperService.isModelLoaded()).toBe(false);
    });
  });

  describe('requestPermissions', () => {
    describe('Android', () => {
      beforeEach(() => {
        Object.defineProperty(Platform, 'OS', { get: () => 'android' });
      });

      it('returns true when granted', async () => {
        jest
          .spyOn(PermissionsAndroid, 'request')
          .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);

        expect(await whisperService.requestPermissions()).toBe(true);
      });

      it('returns false when denied', async () => {
        jest
          .spyOn(PermissionsAndroid, 'request')
          .mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);

        expect(await whisperService.requestPermissions()).toBe(false);
      });

      it('returns false on permission error', async () => {
        jest
          .spyOn(PermissionsAndroid, 'request')
          .mockRejectedValue(new Error('Permission error'));

        expect(await whisperService.requestPermissions()).toBe(false);
      });

      it('does not touch the iOS audio session (manager mode stays null)', async () => {
        jest
          .spyOn(PermissionsAndroid, 'request')
          .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);

        await whisperService.requestPermissions();

        // Android handles mic permission via PermissionsAndroid; the iOS session
        // owner must not be driven, so its mode stays null.
        expect(mockSetAudioSessionOptions).not.toHaveBeenCalled();
        expect(audioSessionManager.getMode()).toBeNull();
      });

      it('requests RECORD_AUDIO permission with correct message', async () => {
        const requestSpy = jest
          .spyOn(PermissionsAndroid, 'request')
          .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);

        await whisperService.requestPermissions();

        expect(requestSpy).toHaveBeenCalledWith(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          expect.objectContaining({
            title: 'Microphone Permission',
            buttonPositive: 'OK',
          }),
        );
      });
    });

    describe('iOS', () => {
      beforeEach(() => {
        Object.defineProperty(Platform, 'OS', { get: () => 'ios' });
        mockSetAudioSessionActivity.mockResolvedValue(true);
      });

      it('drives audioSessionManager into recording mode (not AudioSessionIos directly) and returns true', async () => {
        expect(await whisperService.requestPermissions()).toBe(true);

        // The realtime path now routes the iOS session setup through the SINGLE
        // owner, so its mode is accurate for a later TTS ensurePlayback() (the
        // old direct AudioSessionIos path left mode stale → silent TTS after STT).
        expect(audioSessionManager.getMode()).toBe('record');
        expect(mockSetAudioSessionOptions).toHaveBeenCalledWith(
          expect.objectContaining({ iosCategory: 'playAndRecord' }),
        );
        // Behaviour-neutral: the session is re-activated (not skipped) on the call.
        expect(mockSetAudioSessionActivity).toHaveBeenCalledWith(true);
      });

      it('returns false when audio session activation fails (permission denied)', async () => {
        // A throw on activation is how iOS surfaces a denied mic permission.
        mockSetAudioSessionActivity.mockRejectedValueOnce(
          new Error('Microphone permission denied'),
        );

        expect(await whisperService.requestPermissions()).toBe(false);
        // Activation failed → mode must not advance to record.
        expect(audioSessionManager.getMode()).toBeNull();
      });

      it('does not call PermissionsAndroid', async () => {
        const requestSpy = jest.spyOn(PermissionsAndroid, 'request');

        await whisperService.requestPermissions();

        expect(requestSpy).not.toHaveBeenCalled();
      });

      it('restores playback after stopTranscription so TTS is not silenced (F4)', async () => {
        // Dictation sets the owner to record mode.
        await whisperService.requestPermissions();
        expect(audioSessionManager.getMode()).toBe('record');

        // Stopping dictation must hand the session back to the owner. Previously nothing
        // did, so mode stayed 'record' and the next TTS ensurePlayback() early-returned
        // → silent speech after dictation.
        await whisperService.stopTranscription();
        // restore is fire-and-forget in stopTranscription's finally and now runs through
        // the session owner's serialized queue, so let that microtask settle.
        await new Promise(resolve => setImmediate(resolve));
        expect(audioSessionManager.getMode()).toBe('playback');

        // And a subsequent TTS playback request is actually applied (not skipped).
        mockSetAudioSessionOptions.mockClear();
        await audioSessionManager.ensurePlayback();
        expect(mockSetAudioSessionOptions).toHaveBeenCalledWith(
          expect.objectContaining({ iosCategory: 'playback' }),
        );
      });
    });
  });

  describe('a live recording', () => {
    beforeEach(() => {
      mockValidModelFile();
      onPhone('ios'); // grants the microphone by itself
    });

    /** Android asks the person. Resolves with the way to answer once the question is on screen. */
    const askedForTheMicrophone = () => {
      onPhone('android');
      const asked = deferred<(result: string) => void>();
      jest.spyOn(PermissionsAndroid, 'request').mockImplementationOnce(
        () => new Promise(answer => asked.resolve(answer as (result: string) => void)) as Promise<any>,
      ).mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
      return asked.promise;
    };

    it('needs a model', async () => {
      await expect(whisperService.startRealtimeTranscription(jest.fn())).rejects.toThrow('No Whisper model loaded');
    });

    it('does not start without the microphone permission', async () => {
      await loadContext();
      onPhone('android');
      jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);

      await expect(whisperService.startRealtimeTranscription(jest.fn())).rejects.toThrow('Microphone permission denied');
      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
    });

    it('records while it listens, and closes the microphone on stop', async () => {
      await loadContext();
      await whisperService.startRealtimeTranscription(jest.fn());
      expect(audioRecorderService.isCurrentlyRecording()).toBe(true);
      expect(whisperService.isCurrentlyTranscribing()).toBe(true);

      await whisperService.stopTranscription();
      expect(audioRecorderService.isCurrentlyRecording()).toBe(false);
      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
    });

    it('closes the recording that is opening when stop arrives during the permission question', async () => {
      await loadContext();
      const question = askedForTheMicrophone();
      const start = whisperService.startRealtimeTranscription(jest.fn());
      const answer = await question;
      const stop = whisperService.stopTranscription();
      answer(PermissionsAndroid.RESULTS.GRANTED);
      await Promise.all([start, stop]);

      expect(audioRecorderService.isCurrentlyRecording()).toBe(false);
      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
      await until(() => !lastTranscriber().active);
    });

    it('gives the microphone back when the model is freed during the permission question', async () => {
      await loadContext();
      const question = askedForTheMicrophone();
      const start = whisperService.startRealtimeTranscription(jest.fn());
      const refused = expect(start).rejects.toThrow('stopped before it started');
      const answer = await question;
      const unloaded = whisperService.unloadModel();
      answer(PermissionsAndroid.RESULTS.GRANTED);
      await Promise.all([refused, unloaded]);

      expect(audioRecorderService.isCurrentlyRecording()).toBe(false);
      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
    });

    it('shows the words in the order they were said while the person speaks', async () => {
      await loadContext();
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult);
      lastTranscriber().emitSlice('world', 1);
      lastTranscriber().emitSlice('hello', 0);

      expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'hello world', isCapturing: true }));
    });

    it('takes the final text from the recording, which has the last words the live pass missed', async () => {
      await loadContext(engineModel('hello world and goodbye'));
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult);
      lastTranscriber().emitSlice('hello world');
      await whisperService.stopTranscription();

      expect(await finalText(onResult)).toBe('hello world and goodbye');
    });

    it('keeps the live words when the recording cannot be transcribed', async () => {
      const broken = Promise.reject(new Error('decode failed'));
      broken.catch(() => undefined);
      await loadContext(engineModel(broken as Promise<{ result: string }>));
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult);
      lastTranscriber().emitSlice('hello world');
      await whisperService.stopTranscription();

      expect(await finalText(onResult)).toBe('hello world');
    });

    it('goes on listening when one part could not be decoded', async () => {
      await loadContext();
      await whisperService.startRealtimeTranscription(jest.fn());
      lastTranscriber().callbacks.onError('slice decode failed');

      expect(whisperService.isCurrentlyTranscribing()).toBe(true);
      expect(lastTranscriber().active).toBe(true);
    });

    it('hears the chosen language, live and in the recording, and never translates', async () => {
      const model = await loadContext(engineModel('नमस्ते दुनिया'));
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult, { language: 'hi' });
      await whisperService.stopTranscription();
      expect(await finalText(onResult)).toBe('नमस्ते दुनिया');

      const hindi = { language: 'hi', translate: false, temperature: 0, beamSize: 5 };
      expect(lastTranscriber().options.transcribeOptions).toEqual(hindi);
      expect(model.transcribe).toHaveBeenCalledWith(RECORDED_FILE, hindi);
    });

    it('stops the running recording when a new one starts, and delivers its words', async () => {
      await loadContext(engineModel('what I said'));
      const first = jest.fn();
      await whisperService.startRealtimeTranscription(first);
      const earlier = lastTranscriber();
      await whisperService.startRealtimeTranscription(jest.fn());

      expect(await finalText(first)).toBe('what I said');
      expect(earlier.active).toBe(false);
      await waitUntil(() => lastTranscriber() !== earlier);
      expect(lastTranscriber().active).toBe(true);
    });

    it('records again at once, and works the words out after those of the last recording', async () => {
      const words = deferred<{ result: string }>();
      await loadContext(engineModel(words.promise));
      const before = sessions().length;
      const first = jest.fn();
      await whisperService.startRealtimeTranscription(first);
      await whisperService.stopTranscription();

      // The microphone is open: the person can speak.
      await whisperService.startRealtimeTranscription(jest.fn());
      expect(audioRecorderService.isCurrentlyRecording()).toBe(true);
      expect(sessions().length).toBe(before + 1);

      words.resolve({ result: 'what I said' });
      await waitUntil(() => sessions().length === before + 2);
      // The first recording finishing must not end the second one.
      expect(whisperService.isCurrentlyTranscribing()).toBe(true);
      expect(await finalText(first)).toBe('what I said');
    });

    it('closes the microphone at once when a recording that waits is dropped, and hears nothing of it', async () => {
      const words = deferred<{ result: string }>();
      const model = await loadContext(engineModel(words.promise));
      await whisperService.startRealtimeTranscription(jest.fn());
      await whisperService.stopTranscription();
      const dropped = jest.fn();
      await whisperService.startRealtimeTranscription(dropped);

      const reset = whisperService.forceReset();
      expect(audioRecorderService.isCurrentlyRecording()).toBe(false);
      words.resolve({ result: 'what I said' });
      await reset;
      expect(model.transcribe).toHaveBeenCalledTimes(1);
      expect(dropped).not.toHaveBeenCalled();
    });

    it('delivers the words once when stop arrives twice', async () => {
      const model = await loadContext();
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult);
      await Promise.all([whisperService.stopTranscription(), whisperService.stopTranscription()]);
      await finalText(onResult);
      await flush();

      expect(model.transcribe).toHaveBeenCalledTimes(1);
      expect(onResult.mock.calls.filter(([result]) => !result.isCapturing)).toHaveLength(1);
    });

    it('can be stopped when nothing is recording', async () => {
      await whisperService.stopTranscription();
      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
    });
  });

  describe('forceReset', () => {
    it('drops the recording and its words, and closes the microphone', async () => {
      mockValidModelFile();
      onPhone('ios');
      const model = await loadContext();
      const onResult = jest.fn();
      await whisperService.startRealtimeTranscription(onResult);
      await whisperService.forceReset();

      expect(whisperService.isCurrentlyTranscribing()).toBe(false);
      expect(audioRecorderService.isCurrentlyRecording()).toBe(false);
      expect(lastTranscriber().active).toBe(false);
      expect(model.transcribe).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    });

    it('settles only once the engine is out of the model', async () => {
      mockValidModelFile();
      onPhone('ios');
      const words = deferred<{ result: string }>();
      const model = await loadContext(engineModel(words.promise));
      await whisperService.startRealtimeTranscription(jest.fn());
      await whisperService.stopTranscription();
      await until(() => model.transcribe.mock.calls.length === 1);

      let settled = false;
      const reset = whisperService.forceReset().then(() => { settled = true; });
      await flush();
      expect(settled).toBe(false);
      words.resolve({ result: '' });
      await reset;
    });
  });

  describe('transcribeFile', () => {
    it('needs a model', async () => {
      await expect(whisperService.transcribeFile('/path/to/audio.wav')).rejects.toThrow('No Whisper model loaded');
    });

    it('returns the words in the recording', async () => {
      mockValidModelFile();
      const model = await loadContext();

      expect(await whisperService.transcribeFile('/audio.wav')).toBe('transcribed text');
      expect(model.transcribe).toHaveBeenCalledWith('/audio.wav', expect.objectContaining({ language: 'en' }));
    });

    it('frees the model only after the recording is transcribed', async () => {
      mockValidModelFile();
      const words = deferred<{ result: string }>();
      const model = await loadContext(engineModel(words.promise));
      const transcript = whisperService.transcribeFile('/clip.wav');
      await until(() => model.transcribe.mock.calls.length === 1);
      const unloaded = whisperService.unloadModel();
      await flush();
      expect(model.release).not.toHaveBeenCalled();

      words.resolve({ result: 'hello there' });
      expect(await transcript).toBe('hello there');
      await unloaded;
      expect(model.release).toHaveBeenCalledTimes(1);
      expect(whisperService.isModelLoaded()).toBe(false);
    });
  });
});
