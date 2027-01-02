/**
 * A new person's first chat model is tiny, so their first answer is quick. Reviews then judged the whole app by it
 * (invented photo details, wrong answers), because nothing moved them on. The chat now says it is a quick starter,
 * offers a smarter model once, warns before a photo, tells them when the model has arrived and asks an answer again.
 *
 * Real ChatScreen, composer, download service, catalog and load; only the native leaves are faked.
 */
import { setupChatScreen, renderedThread } from '../../harness/chatHarness';
import { GB } from '../../harness/nativeBoundary';
import { QUICK_STARTER_PROMPTS } from '../../../src/screens/ChatScreen/starterPrompts';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;
type Setup = Partial<Parameters<typeof setupChatScreen>[0]>;

async function starterChat(over: Setup = {}): Promise<{ h: Harness; view: NonNullable<Harness['view']> }> {
  const h = await setupChatScreen({
    navigation: 'real', engine: 'llama', platform: 'android', download: true, vision: true,
    modelName: 'Qwen 3.5 0.8B', modelFileName: 'Qwen3.5-0.8B-Q4_K_M.gguf', modelFileSizeBytes: 0.6 * GB, ...over,
  });
  require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
  const { useDownloadListeners } = require('../../../src/hooks/useDownloads');
  const Listeners = () => { useDownloadListeners(); return null; };
  h.mountBeside(h.React.createElement(Listeners));
  h.render();
  return { h, view: h.view! };
}

async function ask(h: Harness, question: string, answer: string) {
  h.boundary.llama!.scriptCompletion({ text: answer });
  await h.tapSend(question);
  await h.rtl.waitFor(() => expect(renderedThread(h.view!).some(line => line.includes(answer))).toBe(true), { timeout: 8000 });
}

const line = (view: NonNullable<Harness['view']>) => view.getByTestId('smarter-line').props.children as string;

/** Tap the offer and return the native downloads it started. */
async function takeOffer(h: Harness) {
  h.rtl.fireEvent.press(await h.rtl.waitFor(() => h.view!.getByTestId('smarter-get')));
  return h.rtl.waitFor(() => {
    const active = h.boundary.download!.active();
    expect(active.length).toBeGreaterThan(0);
    return active;
  });
}

/** The native side finishes every file of the model. */
async function finishDownloads(h: Harness) {
  await h.rtl.act(async () => {
    for (const row of [...h.boundary.download!.active()]) {
      const path = `${h.boundary.fs!.DocumentDirectoryPath}/models/${row.fileName}`;
      h.boundary.fs!.seedFile(path, row.totalBytes ?? 0);
      h.boundary.download!.events.emit('DownloadComplete', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        bytesDownloaded: row.totalBytes, totalBytes: row.totalBytes, status: 'completed', localUri: `file://${path}`,
      });
    }
  });
}

describe('moving on from the quick starter', () => {
  it('says the first model is a quick starter, before anything is asked', async () => {
    const { h, view } = await starterChat();
    await h.rtl.waitFor(() => expect(view.getByTestId('empty-chat-hint').props.children).toMatch(/quick starter/));
    expect(view.queryByTestId('smarter-model')).toBeNull();
  });

  it('suggests first questions the small model answers well, and sends the one they tap', async () => {
    const { h, view } = await starterChat();
    const starter = await h.rtl.waitFor(() => view.getByRole('button', { name: QUICK_STARTER_PROMPTS[0] }));
    h.boundary.llama!.scriptCompletion({ text: 'Thank you so much.' });
    h.rtl.fireEvent.press(starter);
    await h.rtl.waitFor(() => expect(renderedThread(view).some(l => l.includes('Thank you so much.'))).toBe(true), { timeout: 8000 });
  });

  it('offers a smarter model after the first answer, says how big it is, and downloads it at once', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    await h.rtl.waitFor(() => expect(line(view)).toMatch(/Qwen 3\.5 4B [^]*\d\sGB/));
    expect(view.getByTestId('smarter-computer')).toBeTruthy();
    await takeOffer(h);
    await h.rtl.waitFor(() => expect(line(view)).toMatch(/% done/));
  });

  it('asks once: Not now stays not now after the next answer', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-close')));
    await ask(h, 'and again', 'Hi again.');
    expect(view.queryByTestId('smarter-model')).toBeNull();
    // The way there stays under the answer.
    expect(view.getAllByTestId('try-smarter')).toHaveLength(1);
  });

  it('sits in the chat under the answer, so it never covers it', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    await h.rtl.waitFor(() => view.getByTestId('smarter-model'));
    expect(h.rtl.within(view.getByTestId('chat-message-list')).queryByTestId('smarter-model')).not.toBeNull();
  });

  it('waits while the keyboard is open, and comes once it closes', async () => {
    const { h, view } = await starterChat();
    const keyboard = (up: boolean) => h.rtl.act(() => {
      require('react-native').DeviceEventEmitter.emit(up ? 'keyboardDidShow' : 'keyboardDidHide', { endCoordinates: { height: up ? 300 : 0, screenX: 0, screenY: 0, width: 390 } });
    });
    keyboard(true);
    await ask(h, 'hello', 'Hi there.');
    // The offer is known by now: the answer already carries the way there.
    await h.rtl.waitFor(() => expect(view.getAllByTestId('try-smarter')).toHaveLength(1));
    expect(view.queryByTestId('smarter-model')).toBeNull();
    keyboard(false);
    await h.rtl.waitFor(() => expect(view.getByTestId('smarter-model')).toBeTruthy());
  });

  it('is offered in one chat: the next chat answers without it, and keeps the way there', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    await h.rtl.waitFor(() => view.getByTestId('smarter-model'));
    await h.newChatViaHome();
    await ask(h, 'hello again', 'Hi once more.');
    await h.rtl.waitFor(() => expect(h.view!.getAllByTestId('try-smarter')).toHaveLength(1));
    expect(h.view!.queryByTestId('smarter-model')).toBeNull();
    // Asked for, it comes.
    h.rtl.fireEvent.press(h.view!.getByTestId('try-smarter'));
    await h.rtl.waitFor(() => expect(h.view!.getByTestId('smarter-get')).toBeTruthy());
  });

  it('tells them when it is ready, and one tap switches the chat to it', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    await takeOffer(h);
    await finishDownloads(h);
    const before = h.useAppStore.getState().activeModelId;
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-switch'), { timeout: 8000 }));
    await h.rtl.waitFor(() => expect(h.useAppStore.getState().activeModelId).not.toBe(before));
    expect(h.useAppStore.getState().activeModelId).toMatch(/Qwen3\.5-4B/);
    await h.rtl.waitFor(() => expect(view.queryByTestId('smarter-model')).toBeNull());
  });

  it('asks a poor answer again with the smarter model once it is on the phone', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'A poor answer.');
    await takeOffer(h);
    await finishDownloads(h);
    await h.rtl.waitFor(() => expect(view.getByTestId('smarter-switch')).toBeTruthy(), { timeout: 8000 });
    h.rtl.fireEvent.press(view.getByTestId('smarter-close'));
    h.boundary.llama!.scriptCompletion({ text: 'A better answer.' });
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('try-smarter')));
    await h.rtl.waitFor(() => expect(renderedThread(view).some(l => l.includes('A better answer.'))).toBe(true), { timeout: 8000 });
    expect(h.useAppStore.getState().activeModelId).toMatch(/Qwen3\.5-4B/);
    expect(renderedThread(view).filter(l => l.startsWith('user:'))).toHaveLength(1);
  });

  it('asks a small model\'s answer again with the smarter one they already switched to', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'A poor answer.');
    await takeOffer(h);
    await finishDownloads(h);
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-switch'), { timeout: 8000 }));
    await h.rtl.waitFor(() => expect(h.useAppStore.getState().activeModelId).toMatch(/Qwen3\.5-4B/));
    h.boundary.llama!.scriptCompletion({ text: 'A better answer.' });
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('try-smarter')));
    await h.rtl.waitFor(() => expect(renderedThread(view).some(l => l.includes('A better answer.'))).toBe(true), { timeout: 8000 });
    // It answered, with no offer of yet another model and no word of a quick starter.
    expect(h.useAppStore.getState().activeModelId).toMatch(/Qwen3\.5-4B/);
    expect(view.queryByTestId('smarter-get')).toBeNull();
  });

  it('warns before a photo goes to the small model, and still lets them send it', async () => {
    const { h, view } = await starterChat();
    await h.attachImageViaUI();
    await h.rtl.waitFor(() => expect(line(view)).toMatch(/often gets photos wrong/));
    expect(view.getByTestId('smarter-get')).toBeTruthy();
    await ask(h, 'what is this?', 'A cat.');
  });

  it('offers their computer or Boost when the phone runs nothing smarter', async () => {
    const { h, view } = await starterChat({ ram: { platform: 'android', totalBytes: 3 * GB, availBytes: 2 * GB } });
    await ask(h, 'hello', 'Hi there.');
    await h.rtl.waitFor(() => expect(view.getByTestId('smarter-computer')).toBeTruthy());
    expect(view.getByTestId('smarter-boost')).toBeTruthy();
    expect(view.queryByTestId('smarter-get')).toBeNull();
  });

  it('Use my computer opens the desktop app download page, or the computer when one is paired', async () => {
    const { h, view } = await starterChat();
    const { Linking } = require('react-native');
    const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await ask(h, 'hello', 'Hi there.');
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-computer')));
    expect(opened).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/getoffgridai\.co\/desktop/));
    opened.mockClear();
    const { useRemoteServerStore } = require('../../../src/stores');
    await h.rtl.act(async () => { useRemoteServerStore.getState().addServer({ name: 'My Mac', endpoint: 'http://10.0.0.2:7878', providerType: 'openai-compatible', modelManagement: 'offgrid-desktop-v1' }); });
    h.rtl.fireEvent.press(view.getByTestId('smarter-computer'));
    expect(opened).not.toHaveBeenCalled();
  });

  it('on a phone with room for small models only, says so and puts their computer first', async () => {
    const { h, view } = await starterChat({ ram: { platform: 'android', totalBytes: 6 * GB, availBytes: 4 * GB } });
    await ask(h, 'hello', 'Hi there.');
    await h.rtl.waitFor(() => expect(line(view)).toMatch(/more memory than this phone has/));
    const taps = h.rtl.within(view.getByTestId('smarter-model')).getAllByRole('button').map(button => button.props.testID);
    expect(taps.filter(id => id !== 'smarter-close')).toEqual(['smarter-computer', 'smarter-get']);
  });

  describe('from the everyday starter, LFM3 VL 2B', () => {
    const everyday: Setup = { modelName: 'LFM3 VL 2B', modelFileName: 'LFM3-VL-2B-Q4_K_M.gguf', modelFileSizeBytes: 1.6 * GB };

    it('offers a smarter model once, in words that fit it, and downloads it', async () => {
      const { h, view } = await starterChat(everyday);
      await ask(h, 'hello', 'Hi there.');
      await h.rtl.waitFor(() => expect(line(view)).toMatch(/LFM3 VL 2B is good for everyday questions[^]*\d\sGB/));
      await takeOffer(h);
      await h.rtl.waitFor(() => expect(line(view)).toMatch(/% done/));
    });

    it('Not now stays not now', async () => {
      const { h, view } = await starterChat(everyday);
      await ask(h, 'hello', 'Hi there.');
      h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-close')));
      await ask(h, 'and again', 'Hi again.');
      expect(view.queryByTestId('smarter-model')).toBeNull();
    });
  });

  it('says why the download stopped, and tries again from the card', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    const files = await takeOffer(h);
    const main = files.find(file => file.fileName === 'Qwen3.5-4B-Q4_K_M.gguf')!;
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadError', { ...main, status: 'failed', reason: 'Not enough disk space', reasonCode: 'disk_full' });
    });
    const retry = await h.rtl.waitFor(() => view.getByTestId('smarter-retry'));
    expect(line(view)).toMatch(/space/i);
    h.rtl.fireEvent.press(retry);
    await h.rtl.waitFor(() => expect(view.queryByTestId('smarter-retry')).toBeNull());
  });

  it('refused for space, leaves nothing downloading', async () => {
    const { h, view } = await starterChat();
    await ask(h, 'hello', 'Hi there.');
    // Room for its photo file, which starts first, but not for the model.
    h.boundary.fs!.setFreeBytes(1.5 * GB);
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-get')));
    await h.rtl.waitFor(() => expect(line(view)).toMatch(/space/i));
    await h.rtl.waitFor(() => expect(h.boundary.download!.active()).toHaveLength(0));
  });

  describe('on a phone whose NPU runs only the models checked there, with chat on the NPU', () => {
    const npuPhone: Setup = { modelName: 'LFM3 VL 2B', modelFileName: 'LFM3-VL-2B-Q4_K_M.gguf', modelFileSizeBytes: 1.6 * GB, socModel: 'SM8635' };
    const chatOnNpu = (h: Harness) => h.rtl.act(async () => { h.useAppStore.getState().updateSettings({ inferenceBackend: 'htp' }); });

    it('passes over the model that would run on the CPU there, and says why', async () => {
      const { h, view } = await starterChat(npuPhone);
      await chatOnNpu(h);
      await ask(h, 'hello', 'Hi there.');
      await h.rtl.waitFor(() => expect(line(view)).toMatch(/run slowly on this phone/));
      expect(line(view)).not.toMatch(/Qwen 3\.5 4B/);
      expect(view.getByTestId('smarter-computer')).toBeTruthy();
      // What it does offer runs on LiteRT, which has its own NPU.
      expect((await takeOffer(h)).map(row => row.fileName)).toEqual([expect.stringMatching(/\.litertlm$/)]);
    });

    it('does not offer a switch to one already on the phone', async () => {
      const { h, view } = await starterChat(npuPhone);
      await ask(h, 'hello', 'Hi there.');
      await takeOffer(h);
      await finishDownloads(h);
      await h.rtl.waitFor(() => expect(view.getByTestId('smarter-switch')).toBeTruthy(), { timeout: 8000 });
      await chatOnNpu(h);
      await h.rtl.waitFor(() => expect(view.queryByTestId('smarter-switch')).toBeNull());
    });

    it('offers it again once chat runs on the CPU anyway', async () => {
      const { h, view } = await starterChat(npuPhone);
      await h.rtl.act(async () => { h.useAppStore.getState().updateSettings({ inferenceBackend: 'cpu' }); });
      await ask(h, 'hello', 'Hi there.');
      await h.rtl.waitFor(() => expect(line(view)).toMatch(/Qwen 3\.5 4B/));
    });
  });

  it('does not push someone back to the model they just left, and still gets it when they ask', async () => {
    const { h, view } = await starterChat();
    const { activeModelService } = require('../../../src/services/activeModelService');
    const starter = h.useAppStore.getState().activeModelId!;
    await ask(h, 'hello', 'Hi there.');
    await takeOffer(h);
    await finishDownloads(h);
    h.rtl.fireEvent.press(await h.rtl.waitFor(() => view.getByTestId('smarter-switch'), { timeout: 8000 }));
    await h.rtl.waitFor(() => expect(h.useAppStore.getState().activeModelId).toMatch(/Qwen3\.5-4B/));
    await h.rtl.act(async () => { activeModelService.selectTextModel(starter); });
    await ask(h, 'and again', 'Hi again.');
    await h.rtl.waitFor(() => expect(view.queryByTestId('try-smarter')).not.toBeNull());
    expect(view.queryByTestId('smarter-model')).toBeNull();
    await h.attachImageViaUI();
    expect(view.queryByTestId('smarter-model')).toBeNull();
  });

  it('a model in use on the GPU is never traded for one that would run on the CPU', async () => {
    const { h } = await starterChat();
    h.useAppStore.getState().updateSettings({ inferenceBackend: 'cpu', liteRTBackend: 'gpu' });
    const { smarterModelOffer } = require('../../../src/services/smarterModelOffer');
    const inUse = h.useAppStore.getState().downloadedModels[0];
    const bigger = { ...inUse, id: 'Qwen/4B/Qwen3.5-4B-Q4_K_M.gguf', name: 'Qwen 3.5 4B', fileName: 'Qwen3.5-4B-Q4_K_M.gguf', filePath: '/models/Qwen3.5-4B-Q4_K_M.gguf', fileSize: 2.7 * GB };
    expect((await smarterModelOffer(inUse, [inUse, bigger])).choice).toMatchObject({ kind: 'use', model: { id: bigger.id } });
    const onGpu = await smarterModelOffer({ ...inUse, engine: 'litert' }, [inUse, bigger]);
    expect(onGpu.choice?.kind).not.toBe('use');
    expect(onGpu.tooSlow).toBe(true);
  });

  it('says nothing about a model it does not know', async () => {
    const { h, view } = await starterChat({ modelName: 'My own', modelFileName: 'my-own.gguf' });
    await ask(h, 'hello', 'Hi there.');
    expect(view.queryByTestId('smarter-model')).toBeNull();
    expect(view.queryByTestId('try-smarter')).toBeNull();
  });
});
