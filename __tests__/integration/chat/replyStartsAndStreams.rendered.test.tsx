/**
 * A reply starts without extra engine work, and streams in one row.
 *
 * Real ChatScreen, generation pipeline and llmService; only llama.rn is faked. What the engine is asked
 * to do between the send tap and the completion is what the person waits for, and a row that is mounted
 * again replays its entry fade over the whole reply (Nord 5, 2026-12-28).
 */
import { requireRTL } from '../../harness/nativeBoundary';
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes.
jest.unmock('@react-navigation/native');

it('counts no prompt and clears no cache before a reply, even in a nearly full chat', async () => {
  const h = await setupChatScreen({ engine: 'llama', navigation: 'real' });
  const { waitFor } = requireRTL();
  h.render();
  await h.send('first question', { text: 'First answer.' });
  await waitFor(() => expect(h.view!.queryByText(/First answer\./)).not.toBeNull());

  const llama = h.boundary.llama!;
  // The engine would count this chat as nearly the whole window.
  llama.scriptTokenCount(100_000);
  const countsBefore = llama.calls.tokenize.length;
  const clearsBefore = llama.calls.clearCache.length;

  await h.send('second question', { text: 'Second answer.', completionMeta: { tokens_evaluated: 321 } });
  await waitFor(() => expect(h.view!.queryByText(/Second answer\./)).not.toBeNull());

  expect(llama.calls.tokenize.length).toBe(countsBefore);
  expect(llama.calls.clearCache.length).toBe(clearsBefore);
});

it('keeps one row from the loading dots to the finished reply', async () => {
  const h = await setupChatScreen({ engine: 'llama', navigation: 'real' });
  const { waitFor, act } = requireRTL();
  h.render();
  await h.send('what is the capital of France', { text: 'Paris is the capital.', holdBeforeStream: true, pauseAfter: 'Paris is' } as { text: string });
  await waitFor(() => expect(h.view!.queryByTestId('thinking-indicator')).not.toBeNull());
  const row = h.view!.getByTestId('assistant-message');

  await act(async () => { h.boundary.llama!.releaseStream(); });
  await waitFor(() => expect(h.view!.queryByText(/Paris is/)).not.toBeNull());
  expect(h.view!.getByTestId('assistant-message')).toBe(row);

  await act(async () => { h.boundary.llama!.releaseStream(); });
  await waitFor(() => {
    expect(h.view!.queryByText(/Paris is the capital\./)).not.toBeNull();
    expect(h.view!.queryByTestId('stop-button')).toBeNull();
  });
  // The same mounted view, not a new one with the same text.
  expect(h.view!.getByTestId('assistant-message')).toBe(row);
});
