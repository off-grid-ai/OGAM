/**
 * Play reviews, 2026-05-11 and 2026-09-24 (LM Studio): the server says Connected and cannot be used in a
 * chat. Two ways there. A server the Wi-Fi scan added has no chosen text model, so tapping it marked it
 * "In use" with nothing behind it. And a server that lists no models said only "Connected".
 * Real screens, store and manager; the server is faked at fetch.
 */
import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

jest.unmock('@react-navigation/native');

import { RemoteServersScreen } from '../../../src/screens/RemoteServersScreen';
import { RemoteServerEditorScreen } from '../../../src/screens/RemoteServerEditorScreen';
import { useRemoteServerStore } from '../../../src/stores';
import { withNavigator } from '../../harness/realNavigation';
import { installLmStudio, type LmStudioModel } from '../../harness/lmStudioServer';

let lmStudio: ReturnType<typeof installLmStudio>;
afterEach(() => lmStudio.restore());

const listWith = async (models: LmStudioModel[]) => {
  lmStudio = installLmStudio(models);
  useRemoteServerStore.setState({
    servers: [], serverHealth: {}, discoveredModels: {}, activeServerId: null, activeRemoteTextModelId: null,
  });
  // As the Wi-Fi scan saves one: an address and a name, no chosen model.
  const id = useRemoteServerStore.getState().addServer({
    name: 'Study PC', endpoint: 'http://192.168.1.20:1234', providerType: 'openai-compatible',
  });
  const ui = render(withNavigator(<RemoteServersScreen />));
  await waitFor(() => expect(ui.queryByText(/^Connected/)).not.toBeNull());
  return { ui, id };
};

it('tapping a found server chats with one of its models', async () => {
  const { ui, id } = await listWith([{ key: 'qwen3-8b', loaded: true, reasoning: ['off'] }]);
  fireEvent.press(ui.getByTestId(`server-use-${id}`));
  await waitFor(() => expect(ui.queryByText('In use')).not.toBeNull());
  expect(useRemoteServerStore.getState().getActiveRemoteTextModel()?.id).toBe('qwen3-8b');
});

it('a server with no models to chat with says so, and is not put in use', async () => {
  const { ui, id } = await listWith([]);
  expect(ui.queryByText(/^Connected, no chat models/)).not.toBeNull();
  fireEvent.press(ui.getByTestId(`server-use-${id}`));
  expect(await ui.findByText(/load a model/i)).toBeTruthy();
  expect(ui.queryByText('In use')).toBeNull();
});

it('checking such a server while adding it says what to do', async () => {
  lmStudio = installLmStudio([]);
  const ui = render(withNavigator(<RemoteServerEditorScreen />));
  fireEvent.changeText(await ui.findByTestId('server-name'), 'Study PC');
  fireEvent.changeText(ui.getByTestId('server-endpoint'), 'http://192.168.1.20:1234');
  fireEvent.press(ui.getByTestId('test-connection'));
  expect(await ui.findByText(/Connected \(\d+ms\)\s+It lists no models\. Load a model/)).toBeTruthy();
});
