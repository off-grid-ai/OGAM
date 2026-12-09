import React from 'react';
import { act, create } from 'react-test-renderer';
import { useRemoteServerForm } from '../../../../src/components/RemoteServerEditor/useRemoteServerForm';
import { remoteServerManager } from '../../../../src/services/remoteServerManager';
import type { RemoteServer } from '../../../../src/types';

jest.mock('../../../../src/services/analytics/analytics', () => ({
  flowStarted: jest.fn(),
  flowStep: jest.fn(),
}));
jest.mock('../../../../src/services/remoteServerManager', () => ({
  remoteServerManager: {
    getApiKey: jest.fn(async () => null),
    addServer: jest.fn(async () => ({ id: 'new' })),
    updateServer: jest.fn(async () => {}),
    testConnection: jest.fn(async () => ({})),
    testConnectionByEndpoint: jest.fn(async () => ({
      success: true, models: [{ id: 'MiniMax-M3' }],
    })),
  },
}));
jest.mock('../../../../src/stores', () => ({ useRemoteServerStore: {} }));
jest.mock('../../../../src/services/httpClient', () => ({ isPrivateNetworkEndpoint: () => true }));
jest.mock('../../../../src/components/CustomAlert', () => ({ initialAlertState: {}, showAlert: jest.fn() }));

// Hooks are mounted so edits between renders exercise callback capture and updater ordering.
describe('MiniMax editor defaults', () => {
  it.each(['', 'MiniMax-M2.7', 'custom-model'])('preserves explicit selection %s when testing', async selection => {
    let form!: ReturnType<typeof useRemoteServerForm>;
    function Harness() {
      form = useRemoteServerForm({ visible: true, onClose: jest.fn() });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(React.createElement(Harness)); });
    await act(async () => {
      form.setName('MiniMax');
      form.setEndpoint('https://api.minimax.io/v1');
    });
    await act(async () => { form.setTextModelId(selection); });
    await act(async () => { await form.handleTestConnection(); });
    expect(form.textModelId).toBe(selection || 'MiniMax-M3.1-Flash');
    expect(form.providerType).toBe('minimax');
    expect(remoteServerManager.testConnectionByEndpoint).toHaveBeenCalled();
    await act(async () => { renderer.unmount(); });
  });

  it.each([false, true])('saves the provider matching the edited endpoint without testing (existing: %s)', async existing => {
    const server = existing ? {
      id: 'saved', name: 'MiniMax', endpoint: 'https://api.minimax.io/v1', providerType: 'minimax',
    } as RemoteServer : undefined;
    let form!: ReturnType<typeof useRemoteServerForm>;
    function Harness() {
      form = useRemoteServerForm({ server, visible: true, onClose: jest.fn() });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(React.createElement(Harness)); });
    await act(async () => {
      form.setName('Edited provider');
      form.setEndpoint(existing ? 'https://custom.example/v1' : 'https://api.minimax.io/v1');
    });
    await act(async () => { await form.handleSave(); });
    if (existing) {
      expect(remoteServerManager.updateServer).toHaveBeenCalledWith('saved', expect.objectContaining({ providerType: 'openai-compatible' }));
    } else {
      expect(remoteServerManager.addServer).toHaveBeenCalledWith(expect.objectContaining({ providerType: 'minimax' }));
    }
    await act(async () => { renderer.unmount(); });
  });

  it('preserves an existing provider type on a custom endpoint', async () => {
    const server = {
      id: 'saved', name: 'Custom', endpoint: 'https://custom.example/anthropic',
      providerType: 'anthropic', mediaModels: { text: 'saved-model' },
    } as RemoteServer;
    let form!: ReturnType<typeof useRemoteServerForm>;
    function Harness() {
      form = useRemoteServerForm({ server, visible: true, onClose: jest.fn() });
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(React.createElement(Harness)); });
    await act(async () => { await form.handleTestConnection(); });
    expect(form.providerType).toBe('anthropic');
    expect(form.textModelId).toBe('saved-model');
    await act(async () => { renderer.unmount(); });
  });
});
