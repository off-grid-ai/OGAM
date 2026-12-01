import React from 'react';
import { useAppStore } from '../../stores';
import { cancelNextMessageSuggestion } from '../../services/nextMessageSuggestion';
import { useNextMessageStore } from '../../stores/nextMessageStore';
import { SegmentedRow, BOOL_OPTIONS } from './segmentedRow';

/** Chat settings: offer a suggested next message after each reply. On unless turned off. */
export const NextMessageSuggestionToggle: React.FC = () => {
  const on = useAppStore(s => s.settings.chatSuggestions !== false);
  const updateSettings = useAppStore(s => s.updateSettings);
  return (
    <SegmentedRow<'off' | 'on'>
      label="Suggest a next message"
      description="After each reply, offer one thing to ask next. Tap it to use it."
      options={BOOL_OPTIONS}
      current={on ? 'on' : 'off'}
      onSelect={id => {
        updateSettings({ chatSuggestions: id === 'on' });
        if (id === 'off') {
          // Turned off: nothing more is asked for, and nothing already offered stays on screen.
          void cancelNextMessageSuggestion();
          useNextMessageStore.setState({ byConversation: {} });
        }
      }}
      testIdFor={id => `chat-suggestions-${id}-button`}
    />
  );
};
