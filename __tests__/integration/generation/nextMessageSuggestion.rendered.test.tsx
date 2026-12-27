/**
 * After a reply, the phone offers one thing to ask next, as Desktop does (the shared request and cleanup
 * live in @offgrid/models chat-next-message). It shows above the composer; a tap puts it in the message box,
 * the cross sets it aside, and with "Suggest a next message" off in Chat settings no suggestion is asked for.
 *
 * Real ChatScreen, real composer, real generation and suggestion services; only llama.rn is faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

const inputValue = (h: Harness): string =>
  String((h.view!.getByTestId('chat-input') as unknown as { props: { value?: string } }).props.value ?? '');

async function askWithSuggestion(h: Harness) {
  h.boundary.llama!.scriptCompletions([
    { text: 'Compound interest earns interest on interest.' },
    { text: 'Show me the monthly compounding formula' },
  ]);
  await h.tapSend('Explain compound interest');
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/interest on interest/)).not.toBeNull());
}

describe('suggested next message', () => {
  it('appears after the reply and a tap puts it in the message box', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    await askWithSuggestion(h);

    const chip = await h.rtl.waitFor(() => h.view!.getByTestId('next-message-suggestion'));
    expect(h.view!.getByText('Show me the monthly compounding formula')).toBeTruthy();
    expect(h.boundary.llama!.calls.completion.length).toBe(2);

    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(chip);
    });
    expect(inputValue(h)).toBe('Show me the monthly compounding formula');
    expect(h.view!.queryByTestId('next-message-suggestion')).toBeNull();
  });

  it('writing it does not change the "Last reply" numbers in Chat settings', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    h.boundary.llama!.scriptCompletions([
      { text: 'Compound interest earns interest on interest, so the balance grows faster every single year.' },
      { text: 'Show the formula' },
    ]);
    await h.tapSend('Explain compound interest');
    await h.rtl.waitFor(() => h.view!.getByTestId('next-message-suggestion'));

    const reply = h.useChatStore
      .getState()
      .conversations.flatMap((chat: { messages: Array<{ role: string; generationMeta?: { tokenCount?: number } }> }) => chat.messages)
      .filter((message: { role: string }) => message.role === 'assistant')
      .at(-1);
    const replyTokens = reply.generationMeta.tokenCount;
    expect(replyTokens).toBeGreaterThan('Show the formula'.split(' ').length);

    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(h.view!.getByTestId('chat-settings-icon'));
    });
    await h.rtl.waitFor(() => expect(h.view!.getByText('Last reply')).toBeTruthy());
    expect(h.view!.getByText(`${replyTokens} tokens`)).toBeTruthy();
  });

  it('puts the chat memory back after writing it, so the next message is not read from the start', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    await askWithSuggestion(h);
    await h.rtl.waitFor(() => h.view!.getByTestId('next-message-suggestion'));

    expect(h.boundary.llama!.calls.memory.slice(-4)).toEqual(['run', 'hold', 'run', 'restore']);
  });

  // Lift this once a real Adreno phone has answered right from a restored state (OGAI-E engine check, case 8).
  it('on the graphics chip (OpenCL) the chat memory is not put back, so a wrong restore can never answer', async () => {
    const h = await setupChatScreen({
      navigation: 'real',
      engine: 'llama',
      deviceHardware: 'qcom',
      deferInitialLoad: true,
      nextMessageSuggestions: true,
    });
    const { GeneralGenerationControls } = require('../../../src/components/settings/GeneralGenerationControls');
    const section = h.renderAside(h.React.createElement(GeneralGenerationControls));
    h.rtl.fireEvent.press(await section.findByTestId('backend-opencl-button'));
    section.unmount();
    h.render();
    await askWithSuggestion(h);
    await h.rtl.waitFor(() => h.view!.getByTestId('next-message-suggestion'));

    const { initLlama, memory } = h.boundary.llama!.calls;
    expect(Number(initLlama[initLlama.length - 1].n_gpu_layers)).toBeGreaterThan(0);
    expect(memory.slice(-2)).toEqual(['run', 'run']);
    expect(memory).not.toContain('hold');
  });

  it('the cross sets it aside and leaves the message box empty', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    await askWithSuggestion(h);

    const dismiss = await h.rtl.waitFor(() => h.view!.getByTestId('next-message-suggestion-dismiss'));
    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(dismiss);
    });
    expect(h.view!.queryByTestId('next-message-suggestion')).toBeNull();
    expect(inputValue(h)).toBe('');
  });

  it('a model that thinks anyway gets its thought back and writes the suggestion next', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    h.boundary.llama!.scriptCompletions([
      { text: 'Compound interest earns interest on interest.' },
      { text: '<think>They may want the formula for monthly compounding.' },
      { text: 'Show me the monthly compounding formula' },
    ]);
    await h.tapSend('Explain compound interest');

    await h.rtl.waitFor(() => expect(h.view!.getByTestId('next-message-suggestion')).toBeTruthy());
    expect(h.view!.getByText('Show me the monthly compounding formula')).toBeTruthy();
    const calls = h.boundary.llama!.calls.completion;
    expect(calls.length).toBe(3);
    // The retry starts the reply with the model's own thought, closed, so the line comes next.
    const retry = calls[2][0] as { prompt?: string };
    expect(retry.prompt).toMatch(
      /<\|im_start\|>assistant\n<think>They may want the formula for monthly compounding\.<\/think>\n\n$/,
    );
  });

  it('a model that thinks even after its thought is skipped on the next reply', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: true });
    h.render();
    h.boundary.llama!.scriptCompletions([
      { text: 'Compound interest earns interest on interest.' },
      { text: '<think>They may want the formula.' },
      { text: '<think>Still thinking about it.' },
      { text: 'Simple interest only earns on the principal.' },
    ]);
    await h.tapSend('Explain compound interest');
    await h.rtl.waitFor(() => expect(h.boundary.llama!.calls.completion.length).toBe(3));
    await h.settle(300);
    expect(h.view!.queryByTestId('next-message-suggestion')).toBeNull();

    await h.tapSend('And simple interest?');
    await h.rtl.waitFor(() => expect(h.view!.queryByText(/only earns on the principal/)).not.toBeNull());
    await h.settle(500);
    expect(h.boundary.llama!.calls.completion.length).toBe(4);
    expect(h.view!.queryByTestId('next-message-suggestion')).toBeNull();
  });

  it('with the setting off, the reply is the only call and nothing is offered', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', nextMessageSuggestions: false });
    h.render();
    await askWithSuggestion(h);
    await h.settle(500);

    expect(h.boundary.llama!.calls.completion.length).toBe(1);
    expect(h.view!.queryByTestId('next-message-suggestion')).toBeNull();
  });
});
