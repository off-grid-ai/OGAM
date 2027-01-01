/**
 * DEVICE 2026-07-14 — the reported case was a LITERT model: Stop mid-generation discarded the partial and
 * the message disappeared. The llama sibling test (stopKeepsPartial) covers the same generationService stop
 * path, but the user's engine is LiteRT and the two engines have historically diverged — so this proves the
 * fix on the LiteRT path specifically.
 *
 * SPEC: once tokens are streamed and shown, Stop keeps them as the interrupted reply — never discards.
 *
 * Journey: real mounted ChatScreen + real generationService/stop + real liteRTService; the LiteRT native
 * boundary emits a PARTIAL token then holds (scriptPartialThenHang) so the partial is genuinely on screen
 * and in-flight → observe it + the STOP control → press STOP → assert the partial SURVIVES.
 *
 * RED on HEAD (pre-fix): stopGeneration read generationService.state (empty for LiteRT) → clearStreamingMessage
 * → the partial vanished. GREEN with the fix: keepShownPartialOrClear reads the store → it stays.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { pastDoubleTap } from '../../harness/pastDoubleTap';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

const PARTIAL = 'Looking at the image, I can see a';

describe('Stop mid-generation keeps the partial — LiteRT engine (device 2026-07-14)', () => {
  it('pressing STOP while a LiteRT partial is streaming persists it — the message does not disappear', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
    h.render();
    const { rtl } = h;
    const view = h.view!;

    // The LiteRT native side emits a partial token then holds (no litert_complete) → partial shown, in-flight.
    h.boundary.litert!.scriptPartialThenHang(PARTIAL);
    await h.send('describe this', {} as never);

    // Anti-false-green: the partial really rendered AND the STOP control is present.
    await rtl.waitFor(() => { expect(view.queryByText(new RegExp(PARTIAL))).not.toBeNull(); }, { timeout: 4000 });
    await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).not.toBeNull(); }, { timeout: 4000 });

    // Real gesture: the user taps STOP mid-stream.
    await pastDoubleTap();
    await rtl.act(async () => { rtl.fireEvent.press(view.getByTestId('stop-button')); });

    await rtl.waitFor(() => { expect(view.queryByTestId('stop-button')).toBeNull(); }, { timeout: 4000 });
    await h.settle(50);

    // THE FIX — the LiteRT partial the user saw survives, not discarded.
    expect(view.queryByText(new RegExp(PARTIAL))).not.toBeNull();
  });

  it('shows the words it was still holding, and hides half a tool call, when stopped', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'android' });
    h.enableToolViaUI('calculator');
    h.render();
    const { rtl } = h;
    const view = h.view!;
    const stopAfter = async (words: string) => {
      const answers = view.queryAllByText(/Write it as/).length;
      h.boundary.litert!.scriptPartialThenHang(words);
      await h.tapSend('How do I write it?');
      await rtl.waitFor(() => { expect(view.queryAllByText(/Write it as/)).toHaveLength(answers + 1); }, { timeout: 4000 });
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
