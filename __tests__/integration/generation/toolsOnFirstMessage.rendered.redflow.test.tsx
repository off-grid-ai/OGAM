/**
 * RED-FLOW (UI integration) — the message that loads the model carries the tools the person turned on.
 * Device ground truth (Nord 5, 2026-12-24): with web search on, a chat's first message after opening the
 * app went out with tools=0 (the model was still loading when Send was tapped, so "can it use tools" was
 * answered no), and its second with 7 tools. The person lost web search without a word, and the changed
 * start of the prompt made the phone re-read the whole chat (minutes on its processor).
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

const toolNames = (call: unknown[]): string[] =>
  ((call[0] as { tools?: { function: { name: string } }[] }).tools ?? []).map(t => t.function.name);

// An ordinary question: the app's own suggestions go without web tools (tinyModelWebSearch.rendered.test.tsx).
describe('tools on the message that loads the model', () => {
  it('sends the same tools with the first message as with the second', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', deferInitialLoad: true });
    const { useAppStore } = require('../../../src/stores');
    useAppStore.getState().updateSettings({ enabledTools: ['web_search'] });
    h.render();
    const { completion, initLlama } = h.boundary.llama!.calls;
    expect(initLlama).toHaveLength(0);

    await h.send('How does interest on savings add up', { text: 'It earns interest on interest.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/interest on interest/)).not.toBeNull());
    await h.send('How does inflation change that', { text: 'It eats into the return.' });
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/eats into the return/)).not.toBeNull());

    expect(completion).toHaveLength(2);
    expect(toolNames(completion[0])).toContain('web_search');
    expect(toolNames(completion[0])).toEqual(toolNames(completion[1]));
  });
});
