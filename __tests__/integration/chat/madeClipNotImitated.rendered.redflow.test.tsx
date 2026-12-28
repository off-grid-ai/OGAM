/**
 * Device 2026-12-27 (Gemma 4 E2B, iPhone 17 Pro Max): a chat held a clip the video model had made, under
 * the reply 'Generated video for: "[test] A red ball bouncing on a wooden floor"'. With Video off, the
 * same prompt went to the chat model, which answered with that very line. No clip was made, and the
 * chat said one was.
 *
 * Real stack: ChatScreen, the real send path and history. The chat already holds the clip as the video
 * service writes it. The model must read the clip as a fact on the person's own request, never as a turn
 * of its own that it can repeat (Qwen3 0.6B answered with the note itself, iPhone, 28 Dec 2026), and the chat model is told it makes no pictures or clips itself.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

it('a clip the video model made reaches the chat model on the request it answered, never as a reply to copy', async () => {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
  h.render();
  const prompt = '[test] A red ball bouncing on a wooden floor';

  h.boundary.llama!.scriptCompletions([{ text: 'Red.' }]);
  await h.tapSend('[test] Name one colour.');
  await h.rtl.waitFor(() => expect(h.view!.queryByText('Red.')).not.toBeNull());

  // The video service's own record of a finished clip.
  const { useChatStore } = require('../../../src/stores/chatStore');
  await h.rtl.act(async () => {
    useChatStore.getState().addMessage(h.conversationId!, { role: 'user', content: prompt });
    useChatStore.getState().addMessage(h.conversationId!, {
      role: 'assistant',
      content: `Generated video for: "${prompt}"`,
      turnStatus: 'completed',
      turnKind: 'video',
      attachments: [{ id: 'clip-1', type: 'video', uri: 'file:///clips/clip-1.mp4', width: 832, height: 480 }],
    });
  });

  h.boundary.llama!.scriptCompletions([{ text: 'Turn on Video to make a clip.' }]);
  await h.tapSend(prompt);
  await h.rtl.waitFor(() => expect(h.boundary.llama!.calls.completion.length).toBeGreaterThanOrEqual(2));

  const sent = JSON.stringify(h.boundary.llama!.calls.completion.at(-1)![0]);
  expect(sent).not.toContain('Generated video for');
  expect(sent).toContain("The app's video model made a clip for this.");
  const { messages } = h.boundary.llama!.calls.completion.at(-1)![0] as { messages: Array<{ role: string; content: unknown }> };
  const itsOwnTurns = messages.filter(turn => turn.role === 'assistant').map(turn => JSON.stringify(turn.content));
  expect(itsOwnTurns).toEqual(['"Red."']);
  // And the chat model is told it makes no pictures or clips itself here (no Pro video in this
  // build), so it never claims one: with the copied line gone, Gemma said "Here is an image of a
  // paper boat… (Image generation in progress…)".
  expect(sent).toContain("You can't make pictures or video clips.");
  expect(sent).not.toContain('turn on Video');
  // The clip itself stays in the chat, as made.
  const clip = useChatStore
    .getState()
    .conversations.find((c: { id: string }) => c.id === h.conversationId)
    .messages.find((m: { attachments?: Array<{ id: string }> }) => m.attachments?.some(a => a.id === 'clip-1'));
  expect(clip.content).toBe(`Generated video for: "${prompt}"`);
});
