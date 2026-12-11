/** The setup card: what changes, the undo line, and two buttons that answer the waiting tool. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SetupAskCards } from '../../../src/components/SetupAskCards';
import { askOnPhone, useSetupAsks } from '../../../src/services/selfSetup/setupAsks';

beforeEach(() => useSetupAsks.setState({ asks: [] }));

const ask = { title: 'Add the Review skill', items: ['Use it with /Review'], undo: 'You can remove it in Settings › Skills.' };

it('shows nothing with no question', () => {
  expect(render(<SetupAskCards />).toJSON()).toBeNull();
});

it('Set it up answers yes and the card goes', async () => {
  const view = render(<SetupAskCards />);
  let answer!: Promise<boolean>;
  act(() => { answer = askOnPhone(ask); });
  expect(view.getByText('Add the Review skill')).toBeTruthy();
  expect(view.getByText('Use it with /Review')).toBeTruthy();
  expect(view.getByText('You can remove it in Settings › Skills.')).toBeTruthy();
  fireEvent.press(view.getByTestId('setup-ask-yes'));
  await expect(answer).resolves.toBe(true);
  expect(view.queryByTestId('setup-ask')).toBeNull();
});

it('Not now answers no', async () => {
  const view = render(<SetupAskCards />);
  let answer!: Promise<boolean>;
  act(() => { answer = askOnPhone(ask); });
  fireEvent.press(view.getByTestId('setup-ask-no'));
  await expect(answer).resolves.toBe(false);
});
