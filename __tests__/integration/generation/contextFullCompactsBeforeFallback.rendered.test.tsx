import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

describe('context full in a tool-enabled chat', () => {
  it('retries after compaction on the selected model without a model-change notice', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', backupModel: true });
    h.enableToolViaUI('calculator');
    h.enableGenerationDetailsViaUI();
    h.render();

    // The native engine reports a full context for the first attempt. The next native
    // completion can answer after the app clears and compacts its context.
    h.boundary.llama!.scriptCompletions([
      { completionMeta: { context_full: true } },
      { text: 'Answer from selected model.' },
    ]);
    await h.tapSend('Hi');

    await h.rtl.waitFor(() => {
      expect(h.view!.queryByText('Answer from selected model.')).not.toBeNull();
    }, { timeout: 8000 });
    expect(h.view!.queryByTestId('tool-result-label-model_fallback')).toBeNull();
    const answerMessage = h.view!.getAllByTestId('assistant-message').find(
      message => h.rtl.within(message).queryByText('Answer from selected model.') !== null,
    );
    expect(answerMessage).toBeDefined();
    h.rtl.fireEvent.press(h.rtl.within(answerMessage!).getByTestId('generation-details-toggle'));
    expect(h.view!.getAllByTestId('generation-meta').at(-1)!).toHaveTextContent(/(^| · )Test Model( · |$)/);
  });

  it('keeps reasoning already shown when a full context starts a retry', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
    h.render();
    h.rtl.fireEvent.press(h.view!.getByTestId('quick-settings-button'));
    h.rtl.fireEvent.press(h.view!.getByTestId('quick-thinking-toggle'));
    h.boundary.llama!.scriptCompletions([
      { reasoning: 'I was working through the first attempt.', completionMeta: { context_full: true } },
      { text: 'Answer after compaction.' },
    ]);
    await h.tapSend('Hi');

    await h.rtl.waitFor(() => expect(h.view!.queryByText('Answer after compaction.')).not.toBeNull());
    h.rtl.fireEvent.press(h.view!.getByTestId('assistant-work-toggle'));
    const firstThought = h.view!.getAllByTestId('thinking-block')[0];
    expect(h.rtl.within(firstThought).getByTestId('thinking-block-content'))
      .toHaveTextContent('I was working through the first attempt.');
  });

  it('keeps a reply that filled the window when there is nothing older to shorten, and says it was cut off', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama' });
    h.render();
    h.boundary.llama!.scriptCompletions([
      { text: 'First, the long list the person is reading', completionMeta: { context_full: true, stopped_eos: false } },
      { text: 'A second answer nobody asked for' },
    ]);
    await h.tapSend('Write a very long list');

    await h.rtl.waitFor(() => expect(h.view!.queryByText(/Reply cut off/)).not.toBeNull());
    expect(h.view!.getByText('First, the long list the person is reading')).toBeTruthy();
    expect(h.view!.queryByText('This chat is too long')).toBeNull();
    expect(h.view!.queryByText('A second answer nobody asked for')).toBeNull();
    expect(h.view!.queryByTestId('stop-button')).toBeNull();
  });

  it('shows a context limit after the retry also fills, and ends the busy state', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', backupModel: true });
    h.enableToolViaUI('calculator');
    h.render();
    // Each of the two tries asks with the tools, then without them.
    h.boundary.llama!.scriptCompletions(Array.from({ length: 4 }, () => ({ completionMeta: { context_full: true } })));
    await h.tapSend('Hi');

    await h.rtl.waitFor(() => {
      expect(h.view!.queryByText('This chat is too long')).not.toBeNull();
    }, { timeout: 8000 });
    expect(h.view!.getByText(/Start a new chat, or send a shorter message/)).toBeTruthy();
    expect(h.view!.getByText('New chat')).toBeTruthy(); // both ways on are offered
    expect(h.view!.queryByText('No response')).toBeNull();
    expect(h.view!.queryByTestId('tool-result-label-model_fallback')).toBeNull();
    expect(h.view!.queryByTestId('stop-button')).toBeNull();
    h.rtl.fireEvent.press(h.view!.getByText('Settings'));
    await h.rtl.waitFor(() => {
      expect(h.view!.queryByText('Chat settings')).not.toBeNull();
    }, { timeout: 3000 });
  });
});
