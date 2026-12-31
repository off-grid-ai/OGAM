/**
 * The first chat model on its way opens the chat. PostHog (2026-11-19): half the new people who started
 * their first download left before it finished, because the chat stayed shut until the model was on the
 * phone. Now the chat opens at once, says the model is downloading, and a message sent before it arrives
 * waits in the queue and goes when it arrives.
 *
 * Real ChatScreen, real composer, real download service over the native download fake, real queue and
 * load; only the native leaves (llama.rn, the downloader, the disk) are faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';
import { MB } from '../../harness/nativeBoundary';

jest.unmock('@react-navigation/native');

type Harness = Awaited<ReturnType<typeof setupChatScreen>>;

const FILE = { name: 'Qwen3.5-0.8B-Q4_K_M.gguf', size: 600 * MB, quantization: 'Q4_K_M', downloadUrl: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf' };

/** No chat model chosen, the first one downloading: what a new person has after Start chatting. */
type Row = { downloadId: string; fileName?: string; modelId?: string };

async function firstModelDownloading(modelId = 'unsloth/Qwen3.5-0.8B-GGUF', file = FILE): Promise<{ h: Harness; row: Row }> {
  const h = await setupChatScreen({ navigation: 'real', engine: 'llama', deferInitialLoad: true, download: true });
  const { activeModelService } = require('../../../src/services/activeModelService');
  const { modelDownloadService } = require('../../../src/services/modelDownloadService');
  // The app's boot step: the download service routes each model type to its provider.
  require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
  await h.rtl.act(async () => {
    await activeModelService.unloadTextModel(false);
    await modelDownloadService.start({ modelType: 'text', modelId, file });
  });
  // The app root's native download listeners (App.tsx), which the harness shell does not mount.
  const { useDownloadListeners } = require('../../../src/hooks/useDownloads');
  const Listeners = () => { useDownloadListeners(); return null; };
  h.mountBeside(h.React.createElement(Listeners));
  const row = await h.rtl.waitFor(() => {
    const active = h.boundary.download!.active();
    expect(active).toHaveLength(1);
    return active[0];
  });
  expect(h.useAppStore.getState().activeModelId).toBeNull();
  return { h, row };
}

async function progress(h: Harness, row: Row, fraction: number) {
  await h.rtl.act(async () => {
    h.boundary.download!.events.emit('DownloadProgress', {
      downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
      bytesDownloaded: FILE.size * fraction, totalBytes: FILE.size, status: 'running',
    });
  });
}

describe('the first chat model on its way', () => {
  it('opens the chat, holds the first message, and answers it when the model arrives', async () => {
    const { h, row } = await firstModelDownloading();
    // Start chatting opens the chat straight from setup.
    const view = await h.openScreen('Chat', {});
    await progress(h, row, 0.4);

    // BEFORE the fix: "No Model Selected". Now: the chat, with the model's progress and a live composer.
    await h.rtl.waitFor(() => expect(view.getByTestId('empty-chat-hint').props.children).toMatch(/downloading: 40%/));
    expect(view.queryByText('Needs a chat model.')).toBeNull();

    h.boundary.llama!.scriptCompletion({ text: 'Hello from the phone.' });
    await h.tapSend('hello');

    // The message waits for the model, said in words, and nothing is generated yet.
    await h.rtl.waitFor(() => expect(view.getByText('1 queued')).toBeTruthy());
    expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/^40% · sends when .+ is ready$/);
    expect(view.queryByTestId('queued-send-now-0')).toBeNull();
    expect(h.boundary.llama!.calls.completion).toHaveLength(0);

    // The native side finishes: the model is chosen on arrival, and the waiting message goes.
    const path = `${h.boundary.fs!.DocumentDirectoryPath}/models/${FILE.name}`;
    await h.rtl.act(async () => {
      h.boundary.fs!.seedFile(path, FILE.size);
      h.boundary.download!.events.emit('DownloadComplete', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        bytesDownloaded: FILE.size, totalBytes: FILE.size, status: 'completed', localUri: `file://${path}`,
      });
    });
    await h.rtl.waitFor(() => expect(view.queryByText(/Hello from the phone\./)).not.toBeNull(), { timeout: 8000 });
    expect(h.useAppStore.getState().activeModelId).not.toBeNull();
    expect(view.queryByTestId('queue-indicator')).toBeNull();
  });

  it('says it waits for the internet, never a percent, and goes back to it once online', async () => {
    const { h, row } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadProgress', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        bytesDownloaded: 0, totalBytes: FILE.size, status: 'waiting_for_network',
      });
    });
    const waiting = 'Waiting for the internet. It carries on by itself.';
    await h.rtl.waitFor(() => expect(view.getByTestId('empty-chat-hint').props.children).toContain(waiting));
    expect(view.getByTestId('empty-chat-hint').props.children).not.toMatch(/%/);

    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toBe(waiting));

    // Online again, and the server does not answer.
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadProgress', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        bytesDownloaded: 0, totalBytes: FILE.size, status: 'retrying', reasonCode: 'server_unavailable',
      });
    });
    const silent = "The download server isn't answering. It keeps trying by itself.";
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toBe(silent));

    await progress(h, row, 0.1);
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/^10%/));
  });

  it('offers Retry where the message waits when the download stops', async () => {
    const { h, row } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByText('1 queued')).toBeTruthy());

    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadError', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        status: 'failed', reason: 'Network lost', reasonCode: 'network_lost',
      });
    });

    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/stopped downloading$/));
    expect(view.getByTestId('queue-retry-model-button')).toBeTruthy();
    // The message is still there, waiting.
    expect(view.getByTestId('queued-message-0')).toBeTruthy();
  });

  it('answers the waiting message when a retried download arrives', async () => {
    // Found on the iPhone simulator (2026-12-04): after Retry the model arrived, but the chat said
    // "No Model Selected" and the waiting message never went. A retried download did not choose the
    // model it brought, as a first download does.
    const { h, row } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    h.boundary.llama!.scriptCompletion({ text: 'Hello after the retry.' });
    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByText('1 queued')).toBeTruthy());
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadError', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        status: 'failed', reason: 'Network lost', reasonCode: 'network_lost',
      });
    });

    await h.rtl.waitFor(() => expect(view.getByTestId('queue-retry-model-button')).toBeTruthy());
    await h.rtl.act(async () => { h.rtl.fireEvent.press(view.getByTestId('queue-retry-model-button')); });
    const retried = await h.rtl.waitFor(() => {
      const active = h.boundary.download!.active();
      expect(active).toHaveLength(1);
      return active[0];
    });

    const path = `${h.boundary.fs!.DocumentDirectoryPath}/models/${FILE.name}`;
    await h.rtl.act(async () => {
      h.boundary.fs!.seedFile(path, FILE.size);
      h.boundary.download!.events.emit('DownloadComplete', {
        downloadId: retried.downloadId, fileName: retried.fileName, modelId: retried.modelId,
        bytesDownloaded: FILE.size, totalBytes: FILE.size, status: 'completed', localUri: `file://${path}`,
      });
    });
    await h.rtl.waitFor(() => expect(view.queryByText(/Hello after the retry\./)).not.toBeNull(), { timeout: 8000 });
    expect(h.useAppStore.getState().activeModelId).not.toBeNull();
    expect(view.queryByText('No Model Selected')).toBeNull();
    expect(view.queryByTestId('queue-indicator')).toBeNull();
  });

  it('says the download is paused, not downloading, while it is paused', async () => {
    // Found on emulator-5562 (2026-12-20): with the download paused at 34%, the chat said
    // "LFM3 VL 2B is downloading: 34%" and the queue "34% · sends when … is ready".
    const { h, row } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    await progress(h, row, 0.34);
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadProgress', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        bytesDownloaded: FILE.size * 0.34, totalBytes: FILE.size, status: 'paused',
      });
    });
    await h.rtl.waitFor(() => expect(view.getByTestId('empty-chat-hint').props.children).toMatch(/paused at 34%/));
    expect(view.getByTestId('empty-chat-hint').props.children).not.toMatch(/is downloading/);

    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/^Paused at 34% · sends when .+ is ready$/));
  });

  it('keeps the waiting message on screen when the download is removed, and sends it once a model is picked', async () => {
    // Found on emulator-5562 (2026-12-20): "hi" waited for the download; removing the download
    // made it vanish with no word. It was held out of sight until the next model pick.
    const { h, row } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByText('1 queued')).toBeTruthy());

    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const key = Object.keys(useDownloadStore.getState().downloads)[0];
    await h.rtl.act(async () => { useDownloadStore.getState().remove(key); });

    // Still there, saying what it needs, with the way to give it.
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toBe('Pick a chat model to send'));
    expect(view.getByTestId('queued-message-0')).toBeTruthy();
    expect(view.getByTestId('queue-pick-model-button')).toBeTruthy();
    expect(view.queryByTestId('queue-retry-model-button')).toBeNull();

    // A model arrives on the phone and is picked: the message goes.
    h.boundary.llama!.scriptCompletion({ text: 'Hello after the pick.' });
    const path = `${h.boundary.fs!.DocumentDirectoryPath}/models/${FILE.name}`;
    h.boundary.fs!.seedFile(path, FILE.size);
    const { activeModelService } = require('../../../src/services/activeModelService');
    await h.rtl.act(async () => {
      h.useAppStore.getState().addDownloadedModel({ id: 'unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf', name: 'Qwen3.5-0.8B-Q4_K_M.gguf', author: 'unsloth', filePath: path, fileName: FILE.name, fileSize: FILE.size, quantization: 'Q4_K_M', downloadedAt: new Date().toISOString() });
      activeModelService.selectTextModel('unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf');
    });
    await h.rtl.waitFor(() => expect(view.queryByText(/Hello after the pick\./)).not.toBeNull(), { timeout: 8000 });
    expect(view.queryByTestId('queue-indicator')).toBeNull();
    void row;
  });

  it('a remote chat model picked for the waiting message takes away "Pick a chat model"', async () => {
    const { h } = await firstModelDownloading();
    const view = await h.openScreen('Chat', {});
    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByText('1 queued')).toBeTruthy());
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const key = Object.keys(useDownloadStore.getState().downloads)[0];
    await h.rtl.act(async () => { useDownloadStore.getState().remove(key); });
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-pick-model-button')).toBeTruthy());

    const { useRemoteServerStore } = require('../../../src/stores/remoteServerStore');
    await h.rtl.act(async () => {
      useRemoteServerStore.getState().setActiveServerId('server-1');
      useRemoteServerStore.getState().setActiveRemoteTextModelId('qwen3:8b');
    });
    await h.rtl.waitFor(() => expect(view.queryByTestId('queue-pick-model-button')).toBeNull());
  });

  it('says a full phone is why, and gets a smaller model in one tap', async () => {
    // New-user walk (31 Dec 2026): the chat said only "stopped downloading", Retry did nothing to see, and
    // the reason was in Models > Downloads.
    const { h, row } = await firstModelDownloading('LiquidAI/LFM3-VL-2B-GGUF', {
      name: 'LFM3-VL-2B-Q4_K_M.gguf', size: 1400 * MB, quantization: 'Q4_K_M',
      downloadUrl: 'https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF/resolve/main/LFM3-VL-2B-Q4_K_M.gguf',
    });
    const view = await h.openScreen('Chat', {});
    await h.rtl.act(async () => {
      h.boundary.download!.events.emit('DownloadError', {
        downloadId: row.downloadId, fileName: row.fileName, modelId: row.modelId,
        status: 'failed', reason: 'No space left on device', reasonCode: 'disk_full',
      });
    });
    await h.rtl.waitFor(() => expect(view.getByTestId('empty-chat-hint').props.children).toBe('Not enough storage. Free up space and retry.'));
    // A full phone is not a fault to report: no stats question over it.
    const { useConsentPromptStore } = require('../../../src/services/analytics/consentPrompt');
    expect(useConsentPromptStore.getState().kind).toBeNull();

    await h.tapSend('hello');
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/^Not enough space for /));

    await h.rtl.act(async () => { h.rtl.fireEvent.press(view.getByTestId('empty-chat-smaller-model')); });
    await h.rtl.waitFor(() => {
      const others = h.boundary.download!.active().filter(item => item.modelId !== row.modelId);
      expect(new Set(others.map(item => item.modelId)).size).toBe(1);
    });
    // The question now waits for the smaller one.
    await h.rtl.waitFor(() => expect(view.getByTestId('queue-waiting-label').props.children).toMatch(/sends when .+ is ready$/));

    // An older model used before is still on the phone. The one just asked for is the one that answers.
    const { createDownloadedModel } = require('../../utils/factories');
    const older = createDownloadedModel({ id: 'own/older.gguf', name: 'Older' });
    await h.rtl.act(async () => {
      h.useAppStore.getState().addDownloadedModel(older);
      h.useAppStore.getState().setLastTextModelId(older.id);
    });
    const wanted = h.boundary.download!.active().filter(item => item.modelId !== row.modelId);
    await h.rtl.act(async () => {
      for (const item of wanted) {
        const path = `${h.boundary.fs!.DocumentDirectoryPath}/models/${item.fileName}`;
        h.boundary.fs!.seedFile(path, item.totalBytes!);
        h.boundary.download!.events.emit('DownloadComplete', {
          downloadId: item.downloadId, fileName: item.fileName, modelId: item.modelId,
          bytesDownloaded: item.totalBytes, totalBytes: item.totalBytes, status: 'completed', localUri: `file://${path}`,
        });
      }
    });
    await h.rtl.waitFor(() => expect(h.useAppStore.getState().activeModelId).toContain(wanted[0].modelId), { timeout: 8000 });
  });

  describe('the app closes before the model lands', () => {
    /** What the next launch of the app starts from: the same disk, nothing in memory. */
    const nextLaunch = async () => {
      const disk = require('@react-native-async-storage/async-storage');
      const storage = disk.default ?? disk;
      const saved = await storage.multiGet(await storage.getAllKeys());
      jest.resetModules();
      const freshDisk = require('@react-native-async-storage/async-storage');
      await (freshDisk.default ?? freshDisk).multiSet(saved);
      const { generationService } = require('../../../src/services/generationService');
      const { useChatStore } = require('../../../src/stores/chatStore');
      return { generationService, useChatStore };
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));

    it('keeps the question in its chat, waiting for the model', async () => {
      const { h } = await firstModelDownloading();
      await h.openScreen('Chat', {});
      await h.tapSend('Plan a quiet weekend');
      await h.rtl.waitFor(() => expect(h.view!.getByText('1 queued')).toBeTruthy());
      await h.rtl.act(settle);

      const next = await nextLaunch();
      await h.rtl.waitFor(() => expect(next.generationService.getState().queuedMessages).toHaveLength(1));
      const [question] = next.generationService.getState().queuedMessages;
      expect(question).toMatchObject({ text: 'Plan a quiet weekend', waitsForModel: true });
      expect(next.useChatStore.getState().conversations.map((chat: { id: string }) => chat.id)).toContain(question.conversationId);
    });

    it('does not bring back a question the person removed', async () => {
      const { h } = await firstModelDownloading();
      await h.openScreen('Chat', {});
      await h.tapSend('Never mind this one');
      await h.rtl.waitFor(() => expect(h.view!.getByText('1 queued')).toBeTruthy());
      const { generationService } = require('../../../src/services/generationService');
      await h.rtl.act(async () => {
        generationService.removeFromQueue(generationService.getState().queuedMessages[0].id);
        await settle();
      });

      const next = await nextLaunch();
      await settle();
      expect(next.generationService.getState().queuedMessages).toEqual([]);
    });
  });
});
