/**
 * Hands-free, when nobody speaks: the wait ends knowing it heard nothing, so the silence is never
 * transcribed and the mic is back at once. Only the device microphone is faked.
 */
import { act, renderHook } from '@testing-library/react-native';
import { AudioRecorder } from 'react-native-audio-api';
import { useSilenceEndpoint } from '../../../src/components/ChatInput/useSilenceEndpoint';
import { audioRecorderService } from '../../../src/services/audioRecorderService';
import { voiceSession } from '../../../src/services/voiceSession';
import { useAppStore } from '../../../src/stores';

type BufferEvent = { buffer: { getChannelData: (i: number) => Float32Array }; numFrames: number };

function installMicrophone() {
  const mic = { deliver: (_level: number) => {} };
  (AudioRecorder as unknown as jest.Mock).mockImplementation(() => ({
    enableFileOutput: jest.fn(() => ({ status: 'success' })),
    start: jest.fn(() => ({ status: 'success' })),
    stop: jest.fn(() => ({ status: 'success', path: '/mock/audio/input.wav', duration: 1 })),
    isRecording: jest.fn(() => true),
    onAudioReady: jest.fn((_options: unknown, callback: (event: BufferEvent) => void) => {
      mic.deliver = level =>
        callback({ buffer: { getChannelData: () => new Float32Array(1600).fill(level) }, numFrames: 1600 });
    }),
    clearOnAudioReady: jest.fn(() => {
      mic.deliver = () => {};
    }),
  }));
  return mic;
}

async function handsFreeTurn(levels: (second: number) => number) {
  const mic = installMicrophone();
  let ended = false;
  const { result } = renderHook(() =>
    useSilenceEndpoint({ isInAudioInterfaceMode: () => true, stopTurn: () => { ended = true; } }),
  );
  await audioRecorderService.startRecording();
  act(() => {
    voiceSession.dispatch('userStart');
    result.current.listen();
  });
  for (let tick = 0; tick < 250 && !ended; tick += 1) {
    act(() => {
      mic.deliver(levels(tick / 10));
      jest.advanceTimersByTime(100);
    });
  }
  return { ended, unheard: result.current.endedUnheard() };
}

describe('hands-free silence', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    useAppStore.getState().updateSettings({ voiceTurnMode: 'handsfree', voiceSilenceAfterSpeechMs: 2000 });
  });

  afterEach(() => {
    audioRecorderService.cancelRecording();
    voiceSession.dispatch('userStop');
    jest.useRealTimers();
  });

  it('knows a wait nobody spoke in', async () => {
    expect(await handsFreeTurn(() => 0.001)).toEqual({ ended: true, unheard: true });
  });

  it('keeps a turn somebody spoke in', async () => {
    expect(await handsFreeTurn(second => (second > 1 && second < 3 ? 0.15 : 0.001))).toEqual({ ended: true, unheard: false });
  });
});
