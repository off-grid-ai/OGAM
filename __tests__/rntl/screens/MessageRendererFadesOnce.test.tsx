/**
 * A finished reply does not blank and fade in again (seen on a Nord 5, 2026-12-28).
 *
 * While the reply is being saved the list is one row longer, so the reply stops being the newest row and
 * then is again. Each change used to wrap it anew, which mounts it again and replays the fade.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import { MessageRenderer } from '../../../src/screens/ChatScreen/MessageRenderer';

const reply = { id: 'reply', role: 'assistant' as const, content: 'The capital of Spain is Madrid.', timestamp: 1 };
const row = (displayMessagesLength: number, animateLastN: number) => (
  <MessageRenderer
    item={reply}
    index={1}
    displayMessagesLength={displayMessagesLength}
    animateLastN={animateLastN}
    imageModelLoaded={false}
    isStreaming={false}
    isGeneratingImage={false}
    showGenerationDetails={false}
    onCopy={() => {}}
    onRetry={() => {}}
    onEdit={() => {}}
    onGenerateImage={() => {}}
    onImagePress={() => {}}
  />
);

it('keeps the reply mounted while the list grows by one row and shrinks back', () => {
  const view = render(row(2, 1));
  const first = view.getByTestId('assistant-message');
  view.rerender(row(3, 1));
  expect(view.getByTestId('assistant-message')).toBe(first);
  view.rerender(row(2, 1));
  expect(view.getByTestId('assistant-message')).toBe(first);
});
