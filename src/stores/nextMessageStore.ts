import { create } from 'zustand';

/** One chat's suggested next message: the reply it follows and the words to offer. */
export type NextMessage = { messageId: string; answer: string; text: string };

interface NextMessageState {
  byConversation: Record<string, NextMessage>;
  offer: (conversationId: string, next: NextMessage) => void;
  clear: (conversationId: string) => void;
}

/**
 * The suggested next message for each chat, offered under the input after a reply. Never persisted:
 * a suggestion is only worth showing right after the reply it follows, and a new reply replaces it.
 */
export const useNextMessageStore = create<NextMessageState>()(set => ({
  byConversation: {},
  offer: (conversationId, next) =>
    set(state => ({ byConversation: { ...state.byConversation, [conversationId]: next } })),
  clear: conversationId =>
    set(state => {
      if (!(conversationId in state.byConversation)) return state;
      const { [conversationId]: _cleared, ...rest } = state.byConversation;
      return { byConversation: rest };
    }),
}));
