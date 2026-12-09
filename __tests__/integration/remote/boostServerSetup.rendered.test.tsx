/**
 * Setting up Boost from Remote servers: one tap opens the add-server screen with Boost's name and
 * address filled in, so only the person's own key is left, with a link to get one. And on any new
 * server, a field that was reported missing stops saying so as soon as it is filled in.
 *
 * Real RemoteServersScreen + RemoteServerEditorScreen on a real native stack; real form and stores.
 */
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { NavigationContainer, useNavigation } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { BOOST_SERVER } from '@offgrid/models';
import { RemoteServersScreen } from '../../../src/screens/RemoteServersScreen';
import { RemoteServerEditorScreen } from '../../../src/screens/RemoteServerEditorScreen';

jest.unmock('@react-navigation/native');
jest.mock('react-native-keychain', () =>
  require('../../harness/keyedRemoteServer').keychainModule(),
);

const Stack = createNativeStackNavigator();

const Launcher: React.FC = () => {
  const navigation = useNavigation<any>();
  return (
    <View>
      <TouchableOpacity testID="open-remote-servers" onPress={() => navigation.navigate('RemoteServers')}>
        <Text>Remote Servers</Text>
      </TouchableOpacity>
    </View>
  );
};

async function openRemoteServers() {
  const ui = render(
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false, animation: 'none' }}>
        <Stack.Screen name="Launcher" component={Launcher} />
        <Stack.Screen name="RemoteServers" component={RemoteServersScreen} />
        <Stack.Screen name="RemoteServerEditor" component={RemoteServerEditorScreen} />
      </Stack.Navigator>
    </NavigationContainer>,
  );
  fireEvent.press(ui.getByTestId('open-remote-servers'));
  await waitFor(() => expect(ui.getByTestId('add-server')).toBeTruthy());
  return ui;
}

const valueOf = (node: unknown) => (node as { props: { value?: string } }).props.value;

describe('Set up Boost', () => {
  it('opens the add-server screen with Boost filled in, leaving only the key', async () => {
    const ui = await openRemoteServers();
    fireEvent.press(ui.getByTestId('add-boost-server'));

    await waitFor(() => expect(ui.getByText('Set up Boost')).toBeTruthy());
    await waitFor(() => expect(valueOf(ui.getByTestId('server-name'))).toBe(BOOST_SERVER.name));
    expect(valueOf(ui.getByTestId('server-endpoint'))).toBe(BOOST_SERVER.endpoint);
    expect(valueOf(ui.getByTestId('server-api-key'))).toBe('');
    expect(ui.getByText('API key')).toBeTruthy();
    expect(ui.getByTestId('server-boost-get-key')).toBeTruthy();
  });

  it('Add manually still starts empty', async () => {
    const ui = await openRemoteServers();
    fireEvent.press(ui.getByTestId('add-server'));

    await waitFor(() => expect(ui.getByText('Add a server')).toBeTruthy());
    expect(valueOf(ui.getByTestId('server-name'))).toBe('');
    expect(valueOf(ui.getByTestId('server-endpoint'))).toBe('');
    expect(ui.queryByTestId('server-boost-get-key')).toBeNull();
  });
});

describe('a missing field', () => {
  it('stops saying it is missing once it is filled in', async () => {
    const ui = await openRemoteServers();
    fireEvent.press(ui.getByTestId('add-server'));
    await waitFor(() => expect(ui.getByTestId('test-connection')).toBeTruthy());

    fireEvent.press(ui.getByTestId('test-connection'));
    await waitFor(() => expect(ui.getByText('Server name is required')).toBeTruthy());
    expect(ui.getByText('Endpoint URL is required')).toBeTruthy();

    fireEvent.changeText(ui.getByTestId('server-name'), 'Studio');
    expect(ui.queryByText('Server name is required')).toBeNull();
    expect(ui.getByText('Endpoint URL is required')).toBeTruthy();

    fireEvent.changeText(ui.getByTestId('server-endpoint'), 'http://192.168.1.50:1234');
    expect(ui.queryByText('Endpoint URL is required')).toBeNull();
  });
});
