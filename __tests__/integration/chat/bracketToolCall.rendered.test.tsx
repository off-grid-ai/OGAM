/**
 * LFM3 VL 2B, on a phone: asked about an attached file, it wrote "[use tool: search_…]" as its reply and
 * the person saw that tag as the answer. Real chat and tool loop; only the native engine is scripted.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

async function ask(texts: string[]) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
  h.enableToolViaUI('calculator');
  h.render();
  h.boundary.llama!.scriptCompletions(texts.map(text => ({ text })));
  await h.tapSend('calculator: what is 2+2');
  const replies = () => h.useChatStore.getState().conversations
    .flatMap((c: { messages: { role: string; content: string; toolCalls?: { name: string }[] }[] }) => c.messages);
  return { h, replies };
}

const noTag = /use tool|end tool_call/;

it('runs the tool when the reply is only the tag, then shows the answer', async () => {
  const { h, replies } = await ask(['[use tool: calculator] {expression: "2+2"}', 'It is 4.']);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/It is 4\./)).not.toBeNull(), { timeout: 4000 });
  expect(replies().find((m: { role: string }) => m.role === 'tool')?.content).toContain('4');
  expect(h.view!.queryByText(noTag)).toBeNull();
  expect(replies().some((m: { content: string }) => noTag.test(m.content))).toBe(false);
});

it('runs a tag with no arguments too', async () => {
  const { h, replies } = await ask(["[use tool: calculator] '|end tool_call|'", 'It is 4.']);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/It is 4\./)).not.toBeNull(), { timeout: 4000 });
  expect(replies().flatMap((m: { toolCalls?: { name: string }[] }) => m.toolCalls ?? []).map((c: { name: string }) => c.name)).toEqual(['calculator']);
  expect(h.view!.queryByText(noTag)).toBeNull();
});

it('takes the tag out of a real answer and runs nothing', async () => {
  const { h, replies } = await ask(["[use tool: calculator] '|end tool_call|'\n\nThe codeword is heron."]);
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/The codeword is heron\./)).not.toBeNull(), { timeout: 4000 });
  await h.settle();
  expect(h.view!.queryByText(noTag)).toBeNull();
  expect(replies().at(-1).content.trim()).toBe('The codeword is heron.');
  expect(h.boundary.llama!.calls.completion).toHaveLength(1);
});
