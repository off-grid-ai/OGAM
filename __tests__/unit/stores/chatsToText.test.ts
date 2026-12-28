import { createChatsToText } from '../../../src/stores/chatPersistence';

const chat = (id: string, text: string) => ({
  id,
  title: `Chat "${id}" \u2028 😀`,
  compactionSummary: undefined,
  messages: [{ id: `${id}-1`, role: 'user', content: text, attachments: undefined }],
});

describe('chats as saved text', () => {
  it('is the text JSON.stringify gives, on the first save and after a change', () => {
    const toText = createChatsToText();
    const chats = [chat('a', 'line\nbreak'), chat('b', 'hello')];
    const first = { state: { conversations: chats, activeConversationId: 'a' }, version: 2 };
    expect(toText(first)).toBe(JSON.stringify(first));

    const changed = { ...chats[1], messages: [...chats[1].messages, { id: 'b-2', role: 'assistant', content: 'hi' }] };
    const second = { state: { conversations: [changed, chats[0]], activeConversationId: null }, version: 2 };
    expect(toText(second)).toBe(JSON.stringify(second));
  });

  it('is the text JSON.stringify gives with no chats, no version, and a chat that is not an object', () => {
    const toText = createChatsToText();
    for (const value of [
      { state: { conversations: [], activeConversationId: null } },
      { state: { conversations: [null, undefined, 'x'], activeConversationId: null }, version: 2 },
    ]) {
      expect(toText(value)).toBe(JSON.stringify(value));
    }
  });

  it('reads only the changed chat on the next save', () => {
    const toText = createChatsToText();
    const read: string[] = [];
    const watched = (id: string) => ({ id, get messages() { read.push(id); return []; } });
    const [a, b, c] = ['a', 'b', 'c'].map(watched);
    toText({ state: { conversations: [a, b, c], activeConversationId: null }, version: 2 });
    read.length = 0;
    toText({ state: { conversations: [a, watched('b changed'), c], activeConversationId: null }, version: 2 });
    expect(read).toEqual(['b changed']);
  });
});
