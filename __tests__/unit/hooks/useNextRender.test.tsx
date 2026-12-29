/**
 * A turn that waited for its model reads the chat after the screen's next render. It must get there even when
 * nothing else changes on the screen, or the message is never sent.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { useNextRender } from '../../../src/screens/ChatScreen/useNextRender';

let nextRender: () => Promise<string>;
const Screen = ({ value }: { value: string }) => {
  const latest = React.useRef<string | null>(null);
  latest.current = value;
  nextRender = useNextRender(latest);
  return <Text>{value}</Text>;
};

it('arrives on a screen where nothing else changes', async () => {
  render(<Screen value="loaded" />);
  let got: string | null = null;
  await act(async () => { nextRender().then(value => { got = value; }); });
  expect(got).toBe('loaded');
});

it('gives what the screen shows after the render, not before it', async () => {
  const view = render(<Screen value="loading" />);
  let got: string | null = null;
  await act(async () => {
    nextRender().then(value => { got = value; });
    view.rerender(<Screen value="loaded" />);
  });
  expect(got).toBe('loaded');
});

it('never hangs once the screen is closed', async () => {
  const view = render(<Screen value="last" />);
  view.unmount();
  await expect(nextRender()).resolves.toBe('last');
});
