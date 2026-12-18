// Linking is the device boundary: the keyboard's link arrives from Android.
import { Linking } from 'react-native';
import { dictationSetupStep, startDictationSetupEntry } from '../../../src/services/dictationSetupEntry';

describe('dictationSetupStep', () => {
  it('reads the step from the keyboard link, and nothing from other links', () => {
    expect(dictationSetupStep('offgrid://dictation/mic')).toBe('mic');
    expect(dictationSetupStep('offgrid://dictation/model')).toBe('model');
    expect(dictationSetupStep('offgrid://oauth/callback?code=1')).toBeNull();
    expect(dictationSetupStep(null)).toBeNull();
  });
});

describe('startDictationSetupEntry', () => {
  it("opens Models on the Transcription tab when the keyboard has no model, and ignores other links", async () => {
    const listeners: ((e: { url: string }) => void)[] = [];
    jest.spyOn(Linking, 'addEventListener').mockImplementation(((_: string, fn: (e: { url: string }) => void) => {
      listeners.push(fn);
      return { remove: () => undefined };
    }) as never);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    const opened: { name: string; params?: object }[] = [];
    const stop = startDictationSetupEntry({ isReady: () => true, navigate: (name, params) => opened.push({ name, params }) });

    listeners.forEach(listener => listener({ url: 'offgrid://share/abc' }));
    expect(opened).toEqual([]);
    listeners.forEach(listener => listener({ url: 'offgrid://dictation/model' }));
    expect(opened).toEqual([{ name: 'Main', params: { screen: 'ModelsTab', params: { initialTab: 'transcription' } } }]);
    stop();
  });

  it('opened from cold by the link, waits for the screens, then opens the model list', async () => {
    jest.useFakeTimers();
    jest.spyOn(Linking, 'addEventListener').mockImplementation((() => ({ remove: () => undefined })) as never);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue('offgrid://dictation/model');
    let ready = false;
    const opened: string[] = [];
    startDictationSetupEntry({ isReady: () => ready, navigate: name => opened.push(name) });
    await Promise.resolve();
    await Promise.resolve();
    expect(opened).toEqual([]);
    ready = true;
    jest.advanceTimersByTime(300);
    expect(opened).toEqual(['Main']);
    jest.useRealTimers();
  });
});
