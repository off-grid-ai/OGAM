/**
 * T034 / DEV-B15 (RED) — a completion that hits the max-predict cap (stopped_eos=false at n_predict) must
 * show a "cut off / continue" indication, not truncate silently mid-sentence.
 *
 * Device (B15): a turn hit predicted=1024, stopped_eos=false → the reply was cut off mid-sentence with NO
 * indication; raising max-tokens let it finish (stopped_eos=true). Confirmed wholly-missing in code: llm.ts
 * generateResponse (line 324-332) reads the completion result only for `context_full`; stopped_eos /
 * stopped_limit / truncated are IGNORED, the Message type has no truncation field, and ChatMessage renders
 * no cutoff/continue affordance (grep: zero hits). So a truncated turn is indistinguishable from a finished
 * one to the user.
 *
 * Real gestures: mount ChatScreen (llama — the engine B15 used), send a normal turn (precondition: no cutoff
 * indicator), then send a turn whose completion is TRUNCATED. The truncation is device-shaped, EMERGENT from
 * the boundary: the llama fake's completionMeta emits stopped_eos=false / stopped_limit=1 / tokens_predicted
 * at the cap — exactly what llama.rn returns at n_predict — so the fix (read stopped_eos → render a cutoff
 * affordance) greens it while a normal turn stays clean (falsifiable both ways). No hand-asserted cutoff.
 *
 * RED on HEAD: the cutoff indicator is absent after the truncated turn (silent truncation). FIX-mode target:
 * surface stopped_eos on the message and render a `message-cutoff-indicator` (a "cut off — continue" control)
 * in the assistant bubble.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { resetSharePromptSession, subscribeSharePrompt } from '../../../src/utils/sharePrompt';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

describe('T034 (rendered) — max-predict cutoff must not be silent (DEV-B15)', () => {
  it('shows a cut-off/continue indication when a completion hits the n_predict cap without EOS', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    h.render();

    // A normal (EOS-stopped) turn renders no cutoff indicator — the precondition that makes the assertion
    // below a real transition (the indicator must appear ONLY for a truncated turn, never always-on).
    await h.send('say hi', { text: 'Hi there, all done.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Hi there, all done\./)).not.toBeNull(); });
    expect(h.view!.queryByTestId('message-cutoff-indicator')).toBeNull();

    // A TRUNCATED turn: the completion hit the n_predict cap (stopped_eos=false, stopped_limit=1) and was cut
    // off mid-sentence — the exact B15 device shape, emitted at the boundary.
    await h.send('write a long story', {
      text: 'Once upon a time there was a small village by the sea and',
      completionMeta: { stopped_eos: false, stopped_limit: 1, tokens_predicted: 1024 },
    });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/small village by the sea and/)).not.toBeNull(); });

    // SPEC: the user must see that the reply was cut off (a continue/cut-off affordance). RED on HEAD: the app
    // ignores stopped_eos and renders no such surface — the truncation is silent (B15).
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('message-cutoff-indicator')).not.toBeNull(); }, { timeout: 3000 });
  });

  it('says so when thinking used the whole reply, and does not ask for a rating (OGAM #253)', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    const asked = jest.fn();
    resetSharePromptSession();
    const unsubscribe = subscribeSharePrompt(asked);
    h.render();
    await h.send('one', { text: 'First answer.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/First answer\./)).not.toBeNull(); });
    await h.send('two', { text: 'Second answer.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Second answer\./)).not.toBeNull(); });

    const { useAppStore } = require('../../../src/stores');
    await h.rtl.act(async () => {
      useAppStore.getState().updateSettings({ enabledTools: [], thinkingEnabled: true });
    });
    // The Nord 5 shape: all 1024 tokens were reasoning, no content.
    await h.send('why is the sky blue', {
      reasoning: 'Analyze the request and check the constraints',
      text: '',
      completionMeta: { stopped_eos: false, stopped_limit: 1, tokens_predicted: 1024 },
    });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Thinking used up the whole reply/)).not.toBeNull(); }, { timeout: 3000 });
    // The third turn is the one that would ask.
    await new Promise(resolve => setTimeout(resolve, 2500));
    expect(asked).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('does not ask for a rating after a reply that came back empty', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
    const asked = jest.fn();
    resetSharePromptSession();
    const unsubscribe = subscribeSharePrompt(asked);
    h.render();
    await h.send('one', { text: 'First answer.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/First answer\./)).not.toBeNull(); });
    await h.send('two', { text: 'Second answer.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/Second answer\./)).not.toBeNull(); });
    await h.send('three', { text: '' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/No response/)).not.toBeNull(); });
    await new Promise(resolve => setTimeout(resolve, 2500));
    expect(asked).not.toHaveBeenCalled();
    unsubscribe();
  });
});
