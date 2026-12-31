/**
 * Adding a server says how many models it has. An Off Grid AI computer lists the same model under more
 * than one kind, and it was counted each time: "3 models available" on a server with 2.
 * Real editor; the server is faked at the network.
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';

jest.unmock('@react-navigation/native');

import { RemoteServerEditorScreen } from '../../../src/screens/RemoteServerEditorScreen';
import { withNavigator } from '../../harness/realNavigation';

const ENDPOINT = 'http://192.168.1.20:7878';
const chat = { id: 'chat-model', name: 'Chat model', kind: 'text' };
const picture = { id: 'picture-model', name: 'Picture model', kind: 'image' };
const answers: Record<string, unknown> = {
  '/v1/models': { object: 'list', data: [{ id: chat.id, object: 'model' }] },
  '/v1/models/catalog': { models: [chat, picture].map(m => ({ ...m, org: 'Test', tags: [], files: [] })), kinds: ['text', 'image'] },
  '/v1/models/installed': { installed: [chat.id, picture.id] },
  '/v1/models/active': { text: chat.id, image: picture.id },
};

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

it('counts each model once', async () => {
  global.fetch = jest.fn(async (input: any) => {
    const path = String(input?.url ?? input).replace(ENDPOINT, '').split('?')[0];
    const body = answers[path];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
  }) as never;
  const ui = render(withNavigator(<RemoteServerEditorScreen />));
  fireEvent.changeText(await ui.findByTestId('server-name'), 'Study computer');
  fireEvent.changeText(ui.getByTestId('server-endpoint'), ENDPOINT);
  fireEvent.press(ui.getByTestId('test-connection'));
  expect(await ui.findByText(/2 models available/, {}, { timeout: 8000 })).toBeTruthy();
});
