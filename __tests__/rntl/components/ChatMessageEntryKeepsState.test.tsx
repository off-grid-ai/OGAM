/**
 * A finished reply is drawn, and then the list says it is new, so it fades in. That must not rebuild the row:
 * someone who opened "Work done" in between found it closed again.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { MessageRenderer } from '../../../src/screens/ChatScreen/MessageRenderer';
import type { Message } from '../../../src/types';

const row = (item: Message, animateLastN: number) => (
  <MessageRenderer
    item={item}
    index={0}
    displayMessagesLength={1}
    animateLastN={animateLastN}
    imageModelLoaded={false}
    isStreaming={false}
    isGeneratingImage={false}
    showGenerationDetails={false}
    onCopy={jest.fn()}
    onRetry={jest.fn()}
    onEdit={jest.fn()}
    onGenerateImage={jest.fn()}
    onImagePress={jest.fn()}
  />
);

const message = (content: string): Message => ({ id: 'reply', role: 'assistant', content, timestamp: 1 });

it.each([
  ['a reply with its reasoning', '<think>Six sevens are 42.</think>The answer is 42.'],
  ['a message that is only reasoning', '<think>Six sevens are 42.</think>'],
])('%s keeps "Work done" open when its entry animation starts', (_name, content) => {
  const item = message(content);
  const view = render(row(item, 0));
  expect(view.queryByText(/Six sevens/)).toBeNull();

  fireEvent.press(view.getByTestId('assistant-work-toggle'));
  expect(view.getByText(/Six sevens/)).toBeTruthy();

  view.rerender(row(item, 1));
  expect(view.getByText(/Six sevens/)).toBeTruthy();
});
