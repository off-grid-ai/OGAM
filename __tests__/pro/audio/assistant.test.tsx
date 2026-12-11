/**
 * The phone Assistant opens a new chat ready to talk: voice mode on when a voice is ready here or
 * on your computer, typing when there is none. It never listens on its own.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import { useTTSStore } from '../../../pro/audio/ttsStore';
import { startVoiceAssistant } from '../../../pro/audio/assistant/startAssistant';
import { AssistantScreen } from '../../../pro/audio/assistant/AssistantScreen';

const mockRemote = { server: null as unknown };
jest.mock('../../../src/services/remoteVoicePlayback', () => ({
  activeRemoteVoiceServer: () => mockRemote.server,
}));
const mockReplace = jest.fn();
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ replace: mockReplace }),
}));

let initializeEngine: jest.Mock;
function voice({ downloaded = false, ready = false } = {}): void {
  initializeEngine = jest.fn(async () => undefined);
  const s = useTTSStore.getState();
  useTTSStore.setState({
    isReady: ready,
    initializeEngine,
    settings: {
      ...s.settings,
      interfaceMode: 'chat',
      modelDownloaded: downloaded ? { [s.settings.engineId]: true } : {},
    },
  });
}

beforeEach(() => {
  mockRemote.server = null;
  mockReplace.mockClear();
});

describe('the phone Assistant', () => {
  it('turns voice on and starts the voice on this phone when one is downloaded', () => {
    voice({ downloaded: true });
    expect(startVoiceAssistant()).toBe(true);
    expect(useTTSStore.getState().settings.interfaceMode).toBe('audio');
    expect(initializeEngine).toHaveBeenCalled();
  });

  it('uses the voice already loaded', () => {
    voice({ ready: true });
    expect(startVoiceAssistant()).toBe(true);
  });

  it("uses your computer's voice without starting one here", () => {
    voice();
    mockRemote.server = { id: 'mac' };
    expect(startVoiceAssistant()).toBe(true);
    expect(useTTSStore.getState().settings.interfaceMode).toBe('audio');
    expect(initializeEngine).not.toHaveBeenCalled();
  });

  it('opens for typing when there is no voice yet', () => {
    voice();
    expect(startVoiceAssistant()).toBe(false);
    expect(useTTSStore.getState().settings.interfaceMode).toBe('chat');
  });

  it('its route opens a new chat in its place', () => {
    voice({ downloaded: true });
    render(<AssistantScreen />);
    expect(mockReplace).toHaveBeenCalledWith('Chat', {});
    expect(useTTSStore.getState().settings.interfaceMode).toBe('audio');
  });
});
