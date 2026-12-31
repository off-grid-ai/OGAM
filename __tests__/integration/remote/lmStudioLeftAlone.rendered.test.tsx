/**
 * Play review, 2026-11-18 (LM Studio over the network): replies slow down and chats are compacted all the
 * time. Every check of the server (app start, coming back to the app, opening Remote Servers) sent a chat
 * request to every model it lists. With LM Studio's default just-in-time loading each request LOADS that
 * model and can push out the one in use. And a check the busy computer did not answer in time was stored
 * as "4096 tokens, cannot think", so the next message compacted the chat.
 *
 * Real ChatScreen, discovery, selection and send path. Only the network is faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { installChatStreamServer, type ChatStreamServer } from '../../harness/chatStreamServer';
import { installLmStudio, type LmStudioModel } from '../../harness/lmStudioServer';

jest.unmock('@react-navigation/native');

let chat: ChatStreamServer | null = null;
let lmStudio: ReturnType<typeof installLmStudio> | null = null;
afterEach(() => {
  chat?.restore();
  chat = null;
  lmStudio?.restore();
  lmStudio = null;
});

async function phoneWith(models: LmStudioModel[]) {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', platform: 'android' });
  const { useRemoteServerStore, useAppStore } = require('../../../src/stores');
  const { llmService } = require('../../../src/services/llm');
  const { setActiveRemoteTextModelImpl } = require('../../../src/services/remoteServerManagerUtils');
  await llmService.unloadModel();
  useAppStore.getState().setActiveModelId(null);
  lmStudio = installLmStudio(models);
  const store = () => useRemoteServerStore.getState();
  const serverId: string = store().addServer({
    name: 'LM Studio',
    endpoint: 'http://192.168.1.20:1234',
    providerType: 'openai-compatible',
  });
  const check = () => store().testConnection(serverId);
  const choose = (id: string) => setActiveRemoteTextModelImpl(serverId, id);
  const thinks = (id: string) => store().getModelById(serverId, id)?.capabilities.supportsThinking;
  await check();
  return { h, server: lmStudio, check, choose, thinks };
}

const sse = (text: string) => ({
  sse: [
    { choices: [{ delta: { role: 'assistant', content: text } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ],
});

// About 3,500 tokens: past 80% of the phone's own 4096, far inside the server model's 32K.
const LONG = 'The quarterly plan covers hiring, budget and the launch dates. '.repeat(220);

describe('checking an LM Studio server', () => {
  it('loads none of the models on the computer', async () => {
    const { server, check } = await phoneWith([
      { key: 'in-use', loaded: true },
      { key: 'big-70b' },
      { key: 'coder-32b' },
    ]);
    await check();
    expect(server.loads).toEqual([]);
  });

  it('knows which models think from what the server declares', async () => {
    const { server, thinks } = await phoneWith([
      { key: 'thinker', thinks: true, reasoning: ['off', 'on'] },
      { key: 'plain', reasoning: ['off'] },
    ]);
    expect(thinks('thinker')).toBe(true);
    expect(thinks('plain')).toBe(false);
    expect(server.loads).toEqual([]);
  });

  it('asks a model that does not say, once it is the one chosen, and no other', async () => {
    const { h, server, choose, thinks } = await phoneWith([
      { key: 'in-use', loaded: true },
      { key: 'quiet-thinker', thinks: true },
      { key: 'big-70b' },
    ]);
    await choose('quiet-thinker');
    await h.rtl.waitFor(() => expect(thinks('quiet-thinker')).toBe(true));
    expect(server.loads).toEqual(['quiet-thinker']);
  });
});

describe('a check the busy computer does not answer', () => {
  it('keeps what was known: thinking stays available and a chat that fits is not compacted', async () => {
    const { h, server, check, choose, thinks } = await phoneWith([
      { key: 'in-use', loaded: true, thinks: true },
    ]);
    await choose('in-use');
    server.busy = true;
    await check();
    expect(thinks('in-use')).toBe(true);

    chat = installChatStreamServer();
    chat.reply(sse('Noted.'), sse('Here is the plan.'));
    h.render();
    await h.tapSend(LONG);
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Noted.')).not.toBeNull(), { timeout: 8000 });
    await h.tapSend('Sum it up');
    await h.rtl.waitFor(() => expect(h.view!.queryByText('Here is the plan.')).not.toBeNull(), { timeout: 8000 });
    expect(chat.requests).toHaveLength(2);
  });
});
