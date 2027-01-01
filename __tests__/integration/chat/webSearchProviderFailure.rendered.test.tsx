/**
 * Web search that the provider refuses (403) or cannot serve (503) is a failed search, not an empty one.
 *
 * In a real chat turn the model calls web_search. The search provider answers with an error status. The
 * user opens the turn's work and reads the search result: it must say the search failed, and must not
 * say the web had no results for the query - that would tell the user (and the model) something false.
 *
 * Real ChatScreen, real tool loop, real web_search handler, real chat store and render. Fakes only at
 * the device boundary: the llama.rn / LiteRT engine (scripted tool call, then reply) and the search provider at
 * fetch (harness/webSearchFake).
 */
import { WEB_SEARCH_REASONS } from '@offgrid/models';
import { closeApp, relaunchApp, setupChatScreen } from '../../harness/chatHarness';
import { installWebSearchFake, type WebSearchFake } from '../../harness/webSearchFake';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

const QUERY = 'Off Grid AI release notes';
const FAILED = "Couldn't search the web";
const REPLY = 'I could not search the web just now.';

describe('web search provider failure in a chat turn', () => {
  let search: WebSearchFake | undefined;

  afterEach(() => search?.restore());

  // A refusal reads as one, in words the apps translate; any other failure keeps its HTTP status.
  const reasonFor = (status: number): string => (status === 403 ? WEB_SEARCH_REASONS.refused : `HTTP ${status}`);

  it.each([
    ['llama', 403],
    ['llama', 503],
    ['litert', 403],
    ['litert', 503],
  ] as const)('on %s, a search answered with HTTP %i shows as a failed search', async (engine, status) => {
    const h = await setupChatScreen({ navigation: 'real', engine, platform: engine === 'llama' ? 'ios' : 'android' });
    search = installWebSearchFake(status);
    // Web search is on by default for a new install, so the user has nothing to enable.
    h.render();
    if (engine === 'llama') {
      // llama.rn hands back tool calls in the OpenAI shape the device wire capture shows.
      h.boundary.llama!.scriptCompletions([
        {
          text: '',
          toolCalls: [{
            id: 'call_search_0',
            type: 'function',
            function: { name: 'web_search', arguments: JSON.stringify({ query: QUERY }) },
          }] as never,
        },
        { text: REPLY },
      ]);
    } else {
      h.boundary.litert.scriptTurns([
        { content: '', toolCalls: [{ name: 'web_search', arguments: { query: QUERY } }] },
        { content: REPLY },
      ]);
    }

    // Before: no search has happened in this chat.
    expect(h.view!.queryByTestId('tool-result-label-web_search')).toBeNull();

    await h.tapSend('search the web for the Off Grid AI release notes');
    await h.rtl.waitFor(() => expect(h.view!.getByText(REPLY)).toBeTruthy());

    // The answer may not say it, so the failed search shows with it, before the turn's work is opened.
    await h.rtl.waitFor(() => expect(h.view!.getByTestId('tool-result-label-web_search')).toHaveTextContent(FAILED));

    // Open the turn's work and the search result: there it is in its place, once.
    h.rtl.fireEvent.press(h.view!.getByTestId('assistant-work-toggle'));
    const label = await h.rtl.waitFor(() => h.view!.getByTestId('tool-result-label-web_search'));
    expect(label).not.toHaveTextContent(/no results/i);
    h.rtl.fireEvent.press(h.view!.getByTestId('tool-result-accordion-web_search'));

    await h.rtl.waitFor(() =>
      expect(h.view!.getByText(`Web search is unavailable right now (${reasonFor(status)})`, { exact: false })).toBeTruthy(),
    );
    expect(h.view!.queryByText(/No results found/i)).toBeNull();
  });

  const call = (id: string, query: string) => ({
    text: '',
    toolCalls: [{ id, type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query }) } }] as never,
  });
  const FOUND = '<a class="result-link" href="https://example.org/notes">Release notes</a><td class="result-snippet">What changed.</td>';

  it('still shows the failed search when the chat is opened again', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'ios' });
    search = installWebSearchFake(503);
    h.render();
    h.boundary.llama!.scriptCompletions([call('call_0', QUERY), { text: REPLY }]);
    await h.tapSend('search the web for the release notes');
    await h.rtl.waitFor(() => expect(h.view!.getByText(REPLY)).toBeTruthy());
    await closeApp();

    const app = await relaunchApp();
    const view = await app.openChatFromList(app.renderChatList(), 'search the web for the release notes');
    await app.rtl.waitFor(() => expect(view.getByText(REPLY)).toBeTruthy());
    expect(view.getByTestId('tool-result-label-web_search')).toHaveTextContent(FAILED);
    app.rtl.fireEvent.press(view.getByTestId('assistant-work-toggle'));
    expect(view.getAllByTestId('tool-result-label-web_search')).toHaveLength(1);
  }, 30_000);

  it('keeps the work closed when a later search worked', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'ios' });
    search = installWebSearchFake(503);
    h.render();
    h.boundary.llama!.scriptCompletions([call('call_0', QUERY), call('call_1', 'release notes'), { text: 'Here is what changed.' }]);
    const answerFrom = globalThis.fetch;
    let asked = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const query = decodeURIComponent(`${String(input)} ${typeof init?.body === 'string' ? init.body : ''}`).replace(/\+/g, ' ');
      if (/[?& ]q=release notes/.test(query)) { asked = query; search!.respondWith(200, FOUND); }
      return answerFrom(input, init);
    }) as typeof globalThis.fetch;
    await h.tapSend('search the web for the release notes');
    await h.rtl.waitFor(() => expect(h.view!.getByText('Here is what changed.')).toBeTruthy());

    expect(asked).not.toBe('');
    expect(h.view!.queryByTestId('tool-result-label-web_search')).toBeNull();
    h.rtl.fireEvent.press(h.view!.getByTestId('assistant-work-toggle'));
    const rows = h.view!.getAllByTestId('tool-result-label-web_search');
    expect(rows[0]).toHaveTextContent(FAILED);
    expect(rows[1]).toHaveTextContent('Searched the web');
  }, 30_000);
});
