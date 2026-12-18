/**
 * "I trust this connection": a server reached through the person's own VPN has a public-looking name and
 * no https. They vouch for that one host in the server editor, and from then on it works like a LAN server.
 * Real editor screen, server manager, store and transport policy; only the network is faked.
 */
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';

const VPN = 'http://models.example.com:11434';

async function openEditor(serverId?: string) {
  installNativeBoundary({ fs: true });
  const asked: string[] = [];
  globalThis.fetch = jest.fn(async (url: RequestInfo | URL) => {
    asked.push(String(url));
    return { ok: true, status: 200, url: String(url), json: async () => ({ data: [{ id: 'qwen' }] }), text: async () => '' } as Response;
  }) as typeof fetch;
  const React = require('react');
  const { NavigationContainer } = require('@react-navigation/native');
  const { createNativeStackNavigator } = require('@react-navigation/native-stack');
  const { RemoteServerEditorScreen } = require('../../../src/screens/RemoteServerEditorScreen');
  const { useRemoteServerStore } = require('../../../src/stores');
  const { validateRemoteEndpoint } = require('../../../src/services/remoteTransportPolicy');
  const rtl = requireRTL();
  const Stack = createNativeStackNavigator();
  const view = rtl.render(
    React.createElement(NavigationContainer, null,
      React.createElement(Stack.Navigator, null,
        React.createElement(Stack.Screen, { name: 'RemoteServerEditor', component: RemoteServerEditorScreen, initialParams: { serverId } }))),
  );
  const { AppSwitch } = require('../../../src/components/AppSwitch');
  const trusted = () => view.UNSAFE_getByType(AppSwitch).props.value;
  return { rtl, view, trusted, asked, store: () => useRemoteServerStore.getState(), validateRemoteEndpoint };
}

describe('I trust this connection', () => {
  it('reaches a plain-http VPN host after one clear warning, and remembers it for that host only', async () => {
    const { rtl, view, trusted, asked, store, validateRemoteEndpoint } = await openEditor();
    rtl.fireEvent.changeText(view.getByTestId('server-name'), 'Work VPN');
    rtl.fireEvent.changeText(view.getByTestId('server-endpoint'), VPN);

    // Without it, plain http to a public name is refused before anything leaves the phone.
    expect(() => validateRemoteEndpoint(VPN)).toThrow();

    rtl.fireEvent(view.getByTestId('server-trust'), 'valueChange', true);
    expect(view.getByText(/no https/)).toBeTruthy();
    expect(trusted()).toBe(false);
    await rtl.act(async () => { rtl.fireEvent.press(view.getByText('I trust it')); });
    expect(trusted()).toBe(true);
    expect(view.getByTestId('server-trusted-line')).toBeTruthy();

    rtl.fireEvent.press(view.getByTestId('test-connection'));
    await view.findByText(/Connected \(\d+ms\)/);
    await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('save-server')); });
    await rtl.waitFor(() => expect(store().servers).toHaveLength(1));
    expect(asked.some(url => url.startsWith(VPN))).toBe(true);
    expect(validateRemoteEndpoint(`${VPN}/v1/models`).host).toBe('models.example.com:11434');
    expect(() => validateRemoteEndpoint('http://other.example.com:11434')).toThrow();

    // A server whose address moved is not covered by the old yes.
    const [saved] = store().servers;
    rtl.act(() => store().updateServer(saved.id, { endpoint: 'http://moved.example.com' }));
    expect(() => validateRemoteEndpoint('http://moved.example.com')).toThrow();
    expect(() => validateRemoteEndpoint(VPN)).toThrow();
    view.unmount();
  });

  it('takes the yes back as soon as the address is edited', async () => {
    const { rtl, view, trusted } = await openEditor();
    rtl.fireEvent.changeText(view.getByTestId('server-endpoint'), 'https://models.example.com');
    rtl.fireEvent(view.getByTestId('server-trust'), 'valueChange', true);
    expect(trusted()).toBe(true); // https: no second question
    rtl.fireEvent.changeText(view.getByTestId('server-endpoint'), 'https://models.example.org');
    expect(trusted()).toBe(false);
    view.unmount();
  });
});

describe('A cloud service with your own key', () => {
  it('fills in the name and address in one tap, so the key is all that is left', async () => {
    const { rtl, view } = await openEditor();
    rtl.fireEvent.press(view.getByTestId('server-cloud-openrouter'));
    expect(view.getByTestId('server-name').props.value).toBe('OpenRouter');
    expect(view.getByTestId('server-endpoint').props.value).toBe('https://openrouter.ai/api/v1');
    expect(view.getByTestId('server-cloud-get-key')).toBeTruthy();
  });

  it('offers Boost first, with what it saves', async () => {
    const { view } = await openEditor();
    expect(view.getByTestId('server-cloud-boost')).toHaveTextContent(/^Boost · Up to \d+% off$/);
  });
});
