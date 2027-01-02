/** The setup card: what changes, the undo line, and two buttons that answer the waiting tool. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { useChatStore } from '../../../src/stores/chatStore';
import { SetupAskCards } from '../../../src/components/SetupAskCards';
import { askOnPhone, leaveSetupAsks, useSetupAsks, type SetupAnswer } from '../../../src/services/selfSetup/setupAsks';

beforeEach(() => useSetupAsks.setState({ asks: [] }));

const ask = { title: 'Add the Review skill', items: ['Use it with /Review'], undo: 'You can remove it in Settings › Skills.' };

it('shows nothing with no question', () => {
  expect(render(<SetupAskCards />).toJSON()).toBeNull();
});

it('Set it up answers yes and the card goes', async () => {
  const view = render(<SetupAskCards />);
  let answer!: Promise<SetupAnswer>;
  act(() => { answer = askOnPhone(ask, async () => 'Added it.'); });
  expect(view.getByText('Add the Review skill')).toBeTruthy();
  expect(view.getByText('Use it with /Review')).toBeTruthy();
  expect(view.getByText('You can remove it in Settings › Skills.')).toBeTruthy();
  fireEvent.press(view.getByTestId('setup-ask-yes'));
  await expect(answer).resolves.toEqual({ answer: 'yes', said: 'Added it.' });
  expect(view.queryByTestId('setup-ask')).toBeNull();
});

it('Not now answers no', async () => {
  const view = render(<SetupAskCards />);
  let answer!: Promise<SetupAnswer>;
  act(() => { answer = askOnPhone(ask, async () => 'Added it.'); });
  fireEvent.press(view.getByTestId('setup-ask-no'));
  await expect(answer).resolves.toMatchObject({ answer: 'no' });
});

describe('a card whose reply went on without it', () => {
  const inChat = async (apply: () => Promise<string>) => {
    const conversationId = useChatStore.getState().createConversation('m');
    const view = render(<SetupAskCards />);
    let answer!: Promise<SetupAnswer>;
    act(() => { answer = askOnPhone({ ...ask, conversationId }, apply); });
    act(() => leaveSetupAsks(conversationId));
    await expect(answer).resolves.toMatchObject({ answer: 'open' });
    return { view, conversationId, said: () => useChatStore.getState().getConversationMessages(conversationId).map(m => m.content) };
  };

  it('stays in its chat, and a later yes makes the change and says so there', async () => {
    const apply = jest.fn(async () => 'Added it.');
    const { view, said } = await inChat(apply);
    expect(apply).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('setup-ask-yes')); });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(['Added it.']);
    expect(view.queryByTestId('setup-ask')).toBeNull();
  });

  it('changes nothing on a later Not now', async () => {
    const apply = jest.fn(async () => 'Added it.');
    const { view, said } = await inChat(apply);
    await act(async () => { fireEvent.press(view.getByTestId('setup-ask-no')); });
    expect(apply).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it('a later yes that fails says why', async () => {
    const { view, said } = await inChat(async () => { throw new Error('The file changed.'); });
    await act(async () => { fireEvent.press(view.getByTestId('setup-ask-yes')); });
    expect(said()).toEqual(['The file changed.']);
  });

  it('is not shown in another chat', async () => {
    const { view } = await inChat(async () => 'Added it.');
    act(() => { useChatStore.getState().setActiveConversation(useChatStore.getState().createConversation('m')); });
    expect(view.queryByTestId('setup-ask')).toBeNull();
  });
});
