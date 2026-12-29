/**
 * The engine inside the app (Android EngineHost) is one server, "This phone", offering every model on the phone under
 * its type.
 *
 * The real start-up code, server manager, store and model sorting run. Only the device is faked: the native program
 * that starts the engine, the network it answers on, the disk and the keychain. As on a phone, every start answers on a
 * new address with a new key, and nothing answers without that key.
 */
import { NativeModules } from 'react-native';
import type { NativeFileSystemBoundary } from '../../harness/nativeFileSystem';
import { resetKeychain } from '../../harness/keyedRemoteServer';
import { createDownloadedModel } from '../../utils/factories';
import { startBuiltInEngine } from '../../../src/services/builtInEngine';
import { remoteServerManager } from '../../../src/services/remoteServerManager';
import { useAppStore, useRemoteServerStore } from '../../../src/stores';

jest.mock('react-native-keychain', () => require('../../harness/keyedRemoteServer').keychainModule());
jest.mock('react-native-fs', () => {
  const disk = require('../../harness/nativeFileSystem').createNativeFileSystemBoundary();
  (globalThis as unknown as { __engineDisk: unknown }).__engineDisk = disk;
  return disk.module;
});
const disk = (globalThis as unknown as { __engineDisk: NativeFileSystemBoundary }).__engineDisk;

type Registered = Record<string, { labels: string[]; checkpoints?: Record<string, string>; checkpoint?: string }>;

/** What the engine's /v1/models says for a model it was given, as lemond answers it. */
const OUTPUT: Record<string, string> = {
  transcription: 'transcription', image: 'image', video: 'video', tts: 'speech', embeddings: 'embeddings',
};
const listed = ([id, { labels }]: [string, Registered[string]]) => ({
  id: `user.${id}`,
  object: 'model',
  architecture: {
    input_modalities: labels.includes('vision') ? ['text', 'image'] : ['text'],
    output_modalities: [labels.map(label => OUTPUT[label]).find(Boolean) ?? 'text'],
  },
});

/** The phone's engine program: running at one address with one key at a time. */
function installEngineHost() {
  const originalFetch = globalThis.fetch;
  const starts: Registered[] = [];
  let running: { origin: string; key: string } | null = null;
  NativeModules.EngineHost = {
    isAvailable: async () => true,
    start: async (modelsJson: string) => {
      starts.push(JSON.parse(modelsJson));
      running = { origin: `http://127.0.0.1:${41000 + starts.length}`, key: `key-${starts.length}` };
      return { url: `${running.origin}/api/v1`, key: running.key };
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== running?.origin) throw new TypeError('Network request failed');
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (new Headers(init?.headers).get('Authorization') !== `Bearer ${running.key}`) return json({ error: 'key' }, 401);
    return url.pathname === '/v1/models'
      ? json({ object: 'list', data: Object.entries(starts.at(-1)!).map(listed) })
      : json({ error: 'not found' }, 404);
  }) as typeof globalThis.fetch;
  return {
    starts,
    remove: () => {
      delete NativeModules.EngineHost;
      globalThis.fetch = originalFetch;
    },
  };
}

const phone = () => useRemoteServerStore.getState().servers.find(server => server.name === 'This phone');
const offered = (type: 'text' | 'image' | 'video' | 'voice' | 'transcription' | 'embedding') =>
  (phone()?.modelCatalog?.[type] ?? []).map(model => model.id);

describe('the engine inside the app', () => {
  let host: ReturnType<typeof installEngineHost> | undefined;

  beforeEach(() => {
    disk.reset();
    resetKeychain();
    useRemoteServerStore.getState().clearAllServers();
    useAppStore.setState({ downloadedModels: [] });
  });
  afterEach(() => {
    host?.remove();
    host = undefined;
    useRemoteServerStore.getState().clearAllServers();
  });

  it('offers the chat, speech and pack models on the phone, each under its type', async () => {
    useAppStore.setState({
      downloadedModels: [
        createDownloadedModel({ name: 'Qwen 2B (Q4)', filePath: '/docs/models/qwen.gguf', mmProjPath: '/docs/models/eye.gguf' }),
      ],
    });
    disk.seedFile('/docs/whisper-models/ggml-tiny.bin', 75 * 1024 * 1024);
    disk.seedTextFile('/docs/engine-models/models.json', JSON.stringify({
      picture: { labels: ['image'] }, clip: { labels: ['video'] }, voice: { labels: ['tts'] }, search: { labels: ['embeddings'] },
    }));
    host = installEngineHost();

    await startBuiltInEngine();

    expect(host.starts[0]['Qwen-2B-Q4-'].checkpoints).toEqual({
      main: '/docs/models/qwen.gguf', mmproj: '/docs/models/eye.gguf',
    });
    expect(host.starts[0]['whisper-tiny'].checkpoint).toBe('/docs/whisper-models/ggml-tiny.bin');
    expect(offered('text')).toEqual(['user.Qwen-2B-Q4-']);
    expect(offered('transcription')).toEqual(['user.whisper-tiny']);
    expect(offered('image')).toEqual(['user.picture']);
    expect(offered('video')).toEqual(['user.clip']);
    expect(offered('voice')).toEqual(['user.voice']);
    expect(offered('embedding')).toEqual(['user.search']);
  });

  it('is still one working server after a restart, at the new address, with models added since', async () => {
    host = installEngineHost();
    await startBuiltInEngine();
    const { id, endpoint } = phone()!;
    disk.seedFile('/docs/whisper-models/ggml-base.bin', 140 * 1024 * 1024);

    await startBuiltInEngine();

    expect(useRemoteServerStore.getState().servers).toHaveLength(1);
    expect(phone()!.id).toBe(id);
    expect(phone()!.endpoint).not.toBe(endpoint);
    expect(offered('transcription')).toEqual(['user.whisper-base']);
    expect((await remoteServerManager.testConnection(id)).success).toBe(true);
  });

  it('adds no server in a build without the engine', async () => {
    await startBuiltInEngine();
    expect(useRemoteServerStore.getState().servers).toEqual([]);
  });
});
