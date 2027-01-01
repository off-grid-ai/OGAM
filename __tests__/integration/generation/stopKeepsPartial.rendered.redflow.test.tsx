/**
 * DEVICE 2026-07-14 — pressing Stop mid-generation DISCARDED the partial that was already on screen: the
 * message disappeared. The keep-or-discard decision read generationService's internal state
 * (state.streamingContent / isGenerating), which can be empty/false (LiteRT, or after generationSession.end
 * reset the state before stopGeneration ran) even while the store's streamingMessage — what the user sees —
 * was full. So shown output got thrown away.
 *
 * SPEC (the user's principle): once tokens are streamed and shown, they are NEVER discarded. Stopping keeps
 * the partial as the (interrupted) assistant reply. The decision must read the store's streamingMessage.
 *
 * Journey: real mounted ChatScreen + real generationService/stop path; fake ONLY the llama.rn boundary. The
 * completion streams a partial then PAUSES (pauseAfter) so the partial truly renders → observe it on screen
 * (anti-false-green) → press STOP → assert the partial SURVIVES as a persisted message. The fix is
 * engine-agnostic (it lives in generationService.stopGeneration, which reads the store); llama is used
 * because the boundary fake scripts streaming there.
 *
 * RED on HEAD (pre-fix): after STOP the partial vanishes (clearStreamingMessage). GREEN with the fix: it stays.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { pastDoubleTap } from '../../harness/pastDoubleTap';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

const PARTIAL = 'The capital of France is Paris and it';

describe('Stop mid-generation keeps the shown partial (never discards output) — device 2026-07-14', () => {
  it('pressing STOP while a partial is streaming persists it — the message does not disappear', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.render();
    const { rtl } = h;
    const view = h.view!;

    // Stream a partial, then PAUSE mid-completion so the partial is genuinely on screen (not a flash).
    await h.send('what is the capital of France?', { text: `${PARTIAL} sits on the Seine.`, pauseAfter: PARTIAL } as never);

    // Anti-false-green: the partial really rendered AND the generating STOP control is present.
    await rtl.waitFor(() => { expect(view.queryByText(new RegExp(PARTIAL))).not.toBeNull(); }, { timeout: 4000 });
    await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).not.toBeNull(); }, { timeout: 4000 });

    // Real gesture: the user taps STOP mid-stream.
    await pastDoubleTap();
    await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('stop-button')); });

    // The turn ends (input back to idle)…
    await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).toBeNull(); }, { timeout: 4000 });
    await h.settle(50);

    // THE FIX — the partial the user saw is STILL there (persisted as the interrupted reply), not discarded.
    // RED on HEAD: stopGeneration called clearStreamingMessage → this partial vanished.
    expect(view.queryByText(new RegExp(PARTIAL))).not.toBeNull();
  });

  it('keeps earlier reasoning and tool results when a later tool-loop segment is stopped', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.enableToolViaUI('calculator');
    h.render();
    h.rtl.fireEvent.press(
      await h.rtl.waitFor(() => h.view!.getByTestId('quick-settings-button')),
    );
    h.rtl.fireEvent.press(
      await h.rtl.waitFor(() => h.view!.getByTestId('quick-thinking-toggle')),
    );
    h.boundary.llama!.scriptCompletions([
      {
        reasoning: 'First segment: calculate the value.',
        text: '',
        toolCalls: [
          {
            id: 'calculator-stop-call',
            function: {
              name: 'calculator',
              arguments: JSON.stringify({ expression: '128*256' }),
            },
          },
        ] as never,
      },
      {
        text:
          '<think>Second segment: explain the result.</think>The partial result is 32768 and',
        pauseAfter: 'The partial result is 32768',
      },
    ]);

    await h.tapSend('calculate 128*256 and explain it');
    await h.rtl.waitFor(
      () => {
        expect(h.boundary.llama!.calls.completion).toHaveLength(2);
      },
      { timeout: 4000 },
    );
    await h.rtl.waitFor(
      () => {
        expect(h.view!.queryByText(/The partial result is 32768/)).not.toBeNull();
        expect(h.view!.queryByTestId('stop-button')).not.toBeNull();
      },
      { timeout: 4000 },
    );
    await pastDoubleTap();
    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(h.view!.getByTestId('stop-button'));
    });
    await h.rtl.waitFor(
      () => {
        expect(h.view!.queryByTestId('stop-button')).toBeNull();
        expect(
          h.view!.getByTestId('assistant-work-toggle').props.accessibilityLabel,
        ).toBe('Work stopped');
      },
      { timeout: 4000 },
    );

    h.rtl.fireEvent.press(h.view!.getByTestId('assistant-work-toggle'));
    expect(h.view!.queryByText(/First segment: calculate the value/)).not.toBeNull();
    expect(h.view!.queryByText(/Second segment: explain the result/)).not.toBeNull();
    expect(h.view!.queryByTestId('tool-result-label-calculator')).not.toBeNull();
  });

  it('keeps the work accordion when Stop lands before the next segment emits text', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.enableToolViaUI('calculator');
    h.render();
    h.boundary.llama!.scriptCompletions([
      {
        text: '',
        toolCalls: [
          {
            id: 'calculator-empty-stop-call',
            function: {
              name: 'calculator',
              arguments: JSON.stringify({ expression: '64*64' }),
            },
          },
        ] as never,
      },
      {
        text: 'The result is 4096.',
        holdBeforeStream: true,
      },
    ]);

    await h.tapSend('calculate 64*64 and explain it');
    await h.rtl.waitFor(
      () => {
        expect(h.boundary.llama!.calls.completion).toHaveLength(2);
        expect(h.view!.queryByTestId('stop-button')).not.toBeNull();
        expect(h.view!.queryByTestId('thinking-indicator')).not.toBeNull();
      },
      { timeout: 4000 },
    );

    await pastDoubleTap();
    await h.rtl.act(async () => {
      h.rtl.fireEvent.press(h.view!.getByTestId('stop-button'));
    });
    await h.rtl.waitFor(
      () => {
        expect(h.view!.queryByTestId('stop-button')).toBeNull();
        expect(
          h.view!.getByTestId('assistant-work-toggle').props.accessibilityLabel,
        ).toBe('Work stopped');
      },
      { timeout: 4000 },
    );

    h.rtl.fireEvent.press(h.view!.getByTestId('assistant-work-toggle'));
    expect(h.view!.queryByTestId('tool-result-label-calculator')).not.toBeNull();
  });

  // Nord, 2026-11-02 (LFM3-VL): a token already queued to JS arrived after Stop. The app sends Stop
  // again from that token, and chained .catch on stopCompletion(), which llama.rn's JSI returns as
  // undefined: "Cannot read property 'catch' of undefined" ended the turn in a red error.
  it('a token that arrives after Stop ends the turn as stopped, keeping what was shown', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.render();
    const view = h.view!;
    await h.send('what is the capital of France?', {
      text: `${PARTIAL} sits on the Seine.`,
      pauseAfter: PARTIAL,
      tokensAfterStop: 1,
    } as never);
    await h.rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).not.toBeNull(); }, { timeout: 4000 });

    await pastDoubleTap();
    await h.rtl.act(async () => { h.rtl.fireEvent.press(view.getByTestId('stop-button')); });

    await h.rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).toBeNull(); }, { timeout: 4000 });
    await h.settle(50);
    expect(view.queryByText(new RegExp(PARTIAL))).not.toBeNull();
    expect(h.boundary.llama!.tokenCallbackErrors).toEqual([]);
  });

  it('shows the words it was still holding, and hides half a tool call, when stopped', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.enableToolViaUI('calculator');
    h.render();
    const { rtl } = h;
    const view = h.view!;
    let answers = 0; // the answer before stays on the screen, so this one is counted, not just found
    const stopAfter = async (words: string) => {
      h.boundary.llama!.scriptCompletion({ text: `${words} and more`, pauseAfter: words });
      await h.tapSend('How do I write it?');
      answers += 1;
      await rtl.waitFor(() => { expect(view.queryAllByText(/Write it as/)).toHaveLength(answers); }, { timeout: 4000 });
      await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).not.toBeNull(); }, { timeout: 4000 });
      await h.settle(300); // every word has arrived, and the last of them are held
      await pastDoubleTap();
      await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('stop-button')); });
      await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).toBeNull(); }, { timeout: 4000 });
      await h.settle(50);
      const { useChatStore } = require('../../../src/stores');
      const messages = useChatStore.getState().conversations.flatMap((chat: { messages: { role: string; content: string }[] }) => chat.messages);
      return { answer: messages.filter((m: { role: string }) => m.role === 'assistant').pop()?.content, ran: messages.some((m: { role: string }) => m.role === 'tool') };
    };

    expect(await stopAfter('Write it as {"na')).toEqual({ answer: 'Write it as {"na', ran: false });
    const half = await stopAfter('Write it as {"name": "calculator", "argum');
    expect({ ...half, answer: half.answer.trim() }).toEqual({ answer: 'Write it as', ran: false });
  });
});
