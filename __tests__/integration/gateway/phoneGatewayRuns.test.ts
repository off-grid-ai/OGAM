/**
 * The phone's Gateway answers every model type, over a real HTTP exchange: the real gateway, runners,
 * services and shared wire code run; the socket library, llama.rn, whisper.rn, the diffusion module and the
 * audio decoder are the fakes.
 */
import { gatewayRunModels } from '../../../src/services/phoneGatewayRuns';
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';
import { doMockRealSqlite } from '../../harness/sqliteFake';
import { installNpuSearch } from '../../harness/npuSearch';
import { createDownloadedModel, createONNXImageModel } from '../../utils/factories';

type Answer = { status: number; head: string; body: Buffer; json: () => any };
let connect: (socket: any) => void;
let key = '';

function fakeTcp() {
  jest.doMock('react-native-tcp-socket', () => ({
    createServer: (_: unknown, onConnection: (socket: any) => void) => {
      connect = onConnection;
      return { on: jest.fn(), listen: (_o: unknown, done: () => void) => done(), close: jest.fn() };
    },
  }), { virtual: true });
}

function call(path: string, body: unknown, opts: { key?: string; method?: string; raw?: Buffer; type?: string } = {}): Promise<Answer> {
  const payload = opts.raw ?? Buffer.from(body === undefined ? '' : JSON.stringify(body));
  const head = `${opts.method ?? 'POST'} ${path} HTTP/1.1\r\nAuthorization: Bearer ${opts.key ?? key}\r\n`
    + `Content-Type: ${opts.type ?? 'application/json'}\r\nContent-Length: ${payload.length}\r\n\r\n`;
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    const on: Record<string, (value?: any) => void> = {};
    const add = (value?: string | Uint8Array) => { if (value) chunks.push(Buffer.from(value as any)); };
    connect({
      on: (event: string, fn: (value?: any) => void) => { on[event] = fn; },
      write: add,
      destroy: jest.fn(),
      end: (value?: string | Uint8Array) => {
        add(value);
        const all = Buffer.concat(chunks);
        const cut = all.indexOf('\r\n\r\n');
        const headText = all.subarray(0, cut).toString();
        const bytes = all.subarray(cut + 4);
        resolve({ status: Number(headText.split(' ')[1]), head: headText, body: bytes, json: () => JSON.parse(bytes.toString()) });
      },
    });
    on.data(Buffer.concat([Buffer.from(head), payload]));
  });
}

async function setup(deviceHardware?: string, llamaVision = false, realSqlite = false, socModel?: string) {
  (globalThis as any).__nsfwClassifier = { nsfw: 0.02, classified: [], loadedFrom: [] };
  const boundary = installNativeBoundary({
    ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB }, fs: true, llama: true, whisper: true, deviceHardware, llamaVision, socModel,
  });
  fakeTcp();
  if (realSqlite) doMockRealSqlite();
  const fs = boundary.fs!;
  const docs = fs.module.DocumentDirectoryPath;
  fs.seedFile(`${docs}/nsfw_384_xnnpack_fp32.pte`, 23 * 1024 * 1024);
  fs.seedFile(`${docs}/all-MiniLM-L6-v2-Q8_0.gguf`, 25 * 1024 * 1024); // copied out of the app at first use
  // The recording decoder: half a second of a stereo tone for any saved file. As in an Android release build, a
  // path without file:// is looked up among the files packed in the app, where no recording is.
  require('react-native-audio-api').decodeAudioData = jest.fn(async (source: string, sampleRate: number) => {
    if (!source.startsWith('file://')) throw new Error('Failed to resolve asset for android release build.');
    if (!(await fs.module.exists(source.slice('file://'.length)))) throw new Error(`No file at ${source}`);
    return { numberOfChannels: 2, sampleRate, getChannelData: (i: number) => new Float32Array(sampleRate / 2).fill(i ? 0.5 : 0.1) };
  });
  // A reranking context, as llama.rn behaves: the one-off rerank() aborts the app; the parallel route scores a
  // text (here: how many of the question's words it holds) once it is turned on.
  const llama = require('llama.rn');
  const open = llama.initLlama;
  llama.initLlama = jest.fn(async (params: any) => {
    const context = await open(params);
    if (params.pooling_type !== 'rank') return context;
    let parallel = false;
    return Object.assign(context, {
      rerank: () => { throw new Error('GGML_ASSERT(logits != nullptr) failed'); },
      tokenize: async (text: string) => ({ tokens: text.split(' ') }),
      parallel: {
        enable: async () => { parallel = true; },
        rerank: async (query: string, documents: string[]) => {
          if (!parallel) throw new Error('Parallel mode is not enabled');
          const promise = Promise.resolve(documents
            .map((document, index) => ({ index, document, score: query.split(' ').filter(word => document.includes(word)).length }))
            .sort((x, y) => y.score - x.score));
          return { requestId: 1, promise };
        },
      },
    });
  });
  const gateway = require('../../../src/services/phoneGateway');
  const { useAppStore } = require('../../../src/stores');
  const { useWhisperStore } = require('../../../src/stores/whisperStore');
  await gateway.setPhoneGatewayEnabled(true);
  key = await gateway.phoneGatewayKey();
  return { boundary, fs, docs, useAppStore, useWhisperStore, hooks: require('../../../src/bootstrap/hookRegistry') };
}

afterEach(() => { delete (globalThis as any).__nsfwClassifier; });

it('makes embeddings, one for each text, and says where', async () => {
  await setup();
  const answer = await call('/v1/embeddings', { input: ['a fox', 'a tax form'] });
  expect([answer.status, answer.status === 200 ? '' : answer.body.toString()]).toEqual([200, '']);
  const { data, ran_on: ranOn } = answer.json();
  expect(data).toHaveLength(2);
  expect(data[1].embedding.length).toBeGreaterThan(0);
  expect(ranOn).toMatchObject({ runtime: 'llama.cpp', device: 'cpu', fallback_from: [] });
});

it('refuses a chip the model does not run on, and moves only when told it may', async () => {
  await setup();
  const pinned = await call('/v1/run', { type: 'embed', device: 'hexagon', input: { input: 'a fox' } });
  expect(pinned.status).toBe(409);
  expect(pinned.json().error).toMatchObject({ type: 'engine_pin_not_met', message: expect.stringContaining('llama.cpp on cpu') });
  const moved = await call('/v1/run', { type: 'embed', device: 'hexagon', provider: { allow_fallbacks: true }, input: { input: 'a fox' } });
  expect(moved.json().ran_on).toMatchObject({ device: 'cpu', fallback_from: [{ device: 'hexagon' }] });
});

it('a search model on the AI chip says so, and says when the CPU answered in its place', async () => {
  const { boundary, fs } = await setup('qcom', false, true, 'SM8635');
  const npu = installNpuSearch(boundary);
  const { commitEmbeddingModel } = require('../../../src/services/documents/store');
  const { embeddingService } = require('../../../src/services/rag/embedding');
  const id = 'org/minilm@a/minilm.onnx';
  fs.seedFile(embeddingService.modelPath(id), 1000);
  commitEmbeddingModel({ id, name: 'MiniLM', filePath: '', size: 1000 });

  const pinned = await call('/v1/run', { type: 'embed', device: 'hexagon', input: { input: 'a fox' } });
  expect(pinned.json().ran_on).toMatchObject({ runtime: 'onnxruntime', device: 'hexagon', fallback_from: [] });

  npu.runError = 'The DSP restarted';
  const moved = await call('/v1/embeddings', { input: 'a fox' });
  expect(moved.json().ran_on).toMatchObject({ runtime: 'llama.cpp', device: 'cpu', fallback_from: [{ runtime: 'onnxruntime', device: 'hexagon' }] });
});

it('a search model set to the graphics chip says the processor answered when the chip could not load it', async () => {
  await setup('qcom');
  const llama = require('llama.rn');
  require('../../../src/services/modalityBackends').savePlacements([{ modality: 'embeddings', place: 'gpu', engine: 'llama.cpp' }]);
  const open = llama.initLlama;
  llama.initLlama = jest.fn(async (params: any) => {
    if (params.embedding && params.n_gpu_layers) throw new Error('OpenCL ran out of memory');
    return open(params);
  });
  const { ran_on: ranOn } = (await call('/v1/embeddings', { input: 'a fox' })).json();
  expect(ranOn).toMatchObject({ runtime: 'llama.cpp', device: 'cpu', planned: { device: 'opencl' } });
  expect(ranOn.fallback_from[0]).toMatchObject({ device: 'opencl', reason: expect.stringContaining('OpenCL ran out of memory') });
});

it('names the reranker to get, then ranks with it once it is imported', async () => {
  const { useAppStore, fs, docs } = await setup();
  const ask = { query: 'what do foxes eat', documents: ['tax forms are due', 'foxes eat mice', 'foxes nap'], top_n: 2 };
  const without = await call('/v1/rerank', ask);
  expect(without.status).toBe(409);
  expect(without.json().error.message).toContain('bge-reranker-v2-m3');

  const filePath = `${docs}/models/bge-reranker-v2-m3-Q4_K_M.gguf`;
  fs.seedFile(filePath, 400 * 1024 * 1024);
  useAppStore.setState({ downloadedModels: [createDownloadedModel({ id: 'bge', name: 'bge-reranker-v2-m3', filePath, fileSize: 400 * 1024 * 1024 })] });
  const ranked = await call('/v1/rerank', ask);
  expect(ranked.status).toBe(200);
  expect(ranked.json().results.map((r: any) => r.index)).toEqual([1, 2]);

  const tooLong = await call('/v1/rerank', { query: 'foxes', documents: ['short', 'word '.repeat(5000)] });
  expect(tooLong.status).toBe(400);
  expect(tooLong.json().error.message).toContain('Text 2 is too long');
});

it.each(['ocr', 'label'])('says it cannot do a %s request, and offers no model for it', async type => {
  const answer = await call('/v1/run', { type, input: { input: 'a fox', labels: ['animal'], image: 'data:image/png;base64,AA==' } });
  expect(answer.status).toBe(501);
  expect(answer.json().error.message).toBe("This phone can't do this kind of request.");
  expect(gatewayRunModels().some(model => model.type === type)).toBe(false);
});

it('draws a picture at the size asked and returns the picture itself', async () => {
  const { boundary, useAppStore } = await setup();
  expect((await call('/v1/images/generations', { prompt: 'a fox' })).status).toBe(409);
  const model = createONNXImageModel({ id: 'sd', name: 'SD Test', modelPath: '/models/sd', backend: 'mnn' });
  boundary.fs!.seedFile('/models/sd/unet.mnn', 5 * 1024 * 1024);
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd', generatedImages: [] });
  useAppStore.getState().updateSettings({ imageUseOpenCL: false, enhanceImagePrompts: false });
  boundary.diffusion.module.getLoadedModelPath.mockResolvedValue(model.modelPath);
  await require('../../../src/services/localDreamGenerator').localDreamGeneratorService.loadModel(model.modelPath, 4, {});
  const answer = await call('/v1/images/generations', { prompt: 'a red fox', size: '256x256', steps: 4 });
  expect([answer.status, answer.status === 200 ? '' : answer.body.toString()]).toEqual([200, '']);
  expect(boundary.diffusion.calls.generateImage[0]).toMatchObject({ width: 256, height: 256, steps: 4 });
  expect(answer.json()).toMatchObject({ size: '256x256', ran_on: { runtime: 'mnn', device: 'cpu' } });
  expect(typeof answer.json().data[0].b64_json).toBe('string');
  expect((await call('/v1/images/generations', { prompt: 'a red fox', size: '2048x2048' })).status).toBe(400);
});

it.each([
  { phone: 'a Snapdragon phone', hardware: 'qcom', drewOn: 'opencl', asked: true, moved: 0 },
  { phone: 'a Snapdragon phone whose GPU failed', hardware: 'qcom', drewOn: 'cpu', asked: true, moved: 1 },
  { phone: 'a phone whose GPU is unproven', hardware: 'mt6989', drewOn: 'cpu', asked: false, moved: 0 },
])('a picture on $phone says which chip drew it', async ({ hardware, drewOn, asked, moved }) => {
  const { boundary, useAppStore } = await setup(hardware);
  const model = createONNXImageModel({ id: 'sd', name: 'SD Test', modelPath: '/models/sd', backend: 'mnn' });
  boundary.fs!.seedFile('/models/sd/unet.mnn', 5 * 1024 * 1024);
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd', generatedImages: [] });
  useAppStore.getState().updateSettings({ imageUseOpenCL: true, enhanceImagePrompts: false });
  boundary.diffusion.module.getLoadedModelPath.mockResolvedValue(model.modelPath);
  const draw = boundary.diffusion.module.generateImage.getMockImplementation()!;
  boundary.diffusion.module.generateImage.mockImplementation(async (params: unknown) => ({ ...(await draw(params)), device: drewOn }));
  await require('../../../src/services/localDreamGenerator').localDreamGeneratorService.loadModel(model.modelPath, 4, {});
  const answer = await call('/v1/images/generations', { prompt: 'a red fox', size: '256x256', steps: 4 });
  expect(boundary.diffusion.calls.generateImage[0]).toMatchObject({ useOpenCL: asked });
  expect(answer.json().ran_on).toMatchObject({ runtime: 'mnn', device: drewOn, planned: { device: asked ? 'opencl' : 'cpu' } });
  expect(answer.json().ran_on.fallback_from).toHaveLength(moved);
});

describe('a chat with a picture in it', () => {
  const PNG = 'iVBORw0KGgo=';
  const ask = (url: string) => ({ messages: [{ role: 'user', content: [
    { type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url } },
  ] }] });

  async function withModel(sees: boolean, deviceHardware?: string) {
    const ready = await setup(deviceHardware, sees);
    const { fs, docs, useAppStore } = ready;
    const filePath = `${docs}/models/look.gguf`;
    const mmProjPath = `${docs}/models/look-mmproj.gguf`;
    fs.seedFile(filePath, 500 * 1024 * 1024);
    fs.seedFile(mmProjPath, 100 * 1024 * 1024);
    const model = createDownloadedModel({ id: 'look', name: 'Look 1B', filePath, fileSize: 500 * 1024 * 1024, engine: 'llama', ...(sees ? { isVisionModel: true, mmProjPath } : {}) });
    useAppStore.setState({ downloadedModels: [model], activeModelId: 'look' });
    return ready;
  }

  // Off Snapdragon the engine reaches the GPU through Vulkan: a request for that GPU was refused, because the
  // Gateway knew every Android GPU as OpenCL.
  it.each([
    { phone: 'a Snapdragon', hardware: 'qcom', gpu: 'GPUOpenCL', device: 'opencl', other: 'vulkan' },
    { phone: 'an Exynos phone', hardware: 's5e9945', gpu: 'Vulkan0', device: 'vulkan', other: 'opencl' },
  ])('a chat asked to run on the GPU runs there, by the name that GPU has ($phone)', async ({ hardware, gpu, device, other }) => {
    const { boundary, useAppStore } = await withModel(false, hardware);
    const llama = boundary.llama!;
    llama.module.getBackendDevicesInfo.mockResolvedValue([{ deviceName: gpu, type: 'gpu', description: 'Samsung Xclipse 940' }, { deviceName: 'CPU', type: 'cpu' }]);
    useAppStore.getState().updateSettings({ inferenceBackend: 'opencl', enableGpu: true, gpuLayers: 99 });
    const chat = { type: 'chat', input: { messages: [{ role: 'user', content: 'Hi' }] } };
    llama.scriptCompletion({ text: 'Hello.' });
    const ran = await call('/v1/run', { ...chat, device });
    expect([ran.status, ran.status === 200 ? '' : ran.body.toString()]).toEqual([200, '']);
    expect(ran.json().ran_on).toMatchObject({ runtime: 'llama.cpp', device, fallback_from: [] });
    expect((await call('/v1/run', { ...chat, device: other })).status).toBe(409);
  });

  it.each(['/v1/run', '/v1/chat/completions'])('%s shows the model the picture that was sent, then deletes it', async path => {
    const { boundary, fs } = await withModel(true);
    boundary.llama!.scriptCompletion({ text: 'A red fox.' });
    const chat = ask(`data:image/png;base64,${PNG}`);
    const answer = await call(path, path === '/v1/run' ? { type: 'chat', input: chat } : chat);
    expect([answer.status, answer.status === 200 ? '' : answer.body.toString()]).toEqual([200, '']);
    expect(answer.json().choices[0].message.content).toBe('A red fox.');
    const sent = (boundary.llama!.calls.completion[0][0] as any).messages.find((m: any) => m.role === 'user').content;
    expect(sent.map((part: any) => part.type)).toEqual(['image_url', 'text']);
    const file = sent[0].image_url.url.replace('file://', '');
    expect(file).toMatch(/\.png$/);
    await new Promise(resolve => setImmediate(resolve)); // it goes once the reply has left
    expect(await fs.module.exists(file)).toBe(false);
  });

  it('answers with the model chosen now, not the one still in memory from before', async () => {
    const { boundary, fs, docs, useAppStore } = await withModel(false);
    await call('/v1/run', { type: 'chat', input: { messages: [{ role: 'user', content: 'hi' }] } });
    const filePath = `${docs}/models/next.gguf`;
    fs.seedFile(filePath, 500 * 1024 * 1024);
    const next = createDownloadedModel({ id: 'next', name: 'Next 1B', filePath, fileSize: 500 * 1024 * 1024, engine: 'llama' });
    useAppStore.setState({ downloadedModels: [...useAppStore.getState().downloadedModels, next], activeModelId: 'next' });
    const listed = (await call('/v1/models', undefined, { method: 'GET' })).json().data[0];
    expect(listed).toMatchObject({ id: 'Next 1B', loaded: false });
    const answer = await call('/v1/run', { type: 'chat', model: 'Next 1B', input: { messages: [{ role: 'user', content: 'hi' }] } });
    expect([answer.status, answer.json().model]).toEqual([200, 'Next 1B']);
    const opened = boundary.llama!.calls.initLlama.map(params => String(params.model)).filter(path => !path.includes('MiniLM'));
    expect(opened.at(-1)).toContain('next.gguf');
  });

  it('a model without vision says so instead of answering blind', async () => {
    const { boundary } = await withModel(false);
    const answer = await call('/v1/run', { type: 'chat', input: ask(`data:image/png;base64,${PNG}`) });
    expect(answer.status).toBe(400);
    expect(answer.json().error).toMatchObject({ type: 'model_has_no_vision', message: expect.stringContaining('look cannot look at pictures') });
    expect(boundary.llama!.calls.completion).toHaveLength(0);
  });
});

describe('while the phone is answering a chat', () => {
  const HI = { messages: [{ role: 'user', content: 'hi' }] };
  const later = () => { let done!: (value?: any) => void; const wait = new Promise<any>(resolve => { done = resolve; }); return { wait, done }; };

  async function withChat() {
    const ready = await setup();
    const filePath = `${ready.docs}/models/small.gguf`;
    ready.fs.seedFile(filePath, 500 * 1024 * 1024);
    ready.useAppStore.setState({ downloadedModels: [createDownloadedModel({ id: 'small', name: 'Small 1B', filePath, fileSize: 500 * 1024 * 1024, engine: 'llama' })], activeModelId: 'small' });
    await require('../../../src/services/activeModelService').activeModelService.loadTextModel('small');
    const { useChatStore } = require('../../../src/stores');
    const { generationService } = require('../../../src/services/generationService');
    const id = useChatStore.getState().createConversation('small');
    useChatStore.getState().addMessage(id, { role: 'user', content: 'What does example.com say?' });
    const shown = () => useChatStore.getState().getConversationMessages(id);
    return { ...ready, generationService, id, shown };
  }

  it('says it is busy between the chat\'s tool steps, and leaves the chat\'s memory alone', async () => {
    const { boundary, generationService, id, shown } = await withChat();
    const llama = boundary.llama!;
    const reading = later();
    const page = later();
    const realFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => { reading.done(); return page.wait; }) as any;
    try {
      llama.scriptCompletions([
        { text: '<tool_call>{"name": "read_url", "arguments": {"url": "https://example.com"}}</tool_call>' },
        { text: 'It is an example page.' },
      ]);
      const chat = generationService.generateWithTools(id, shown(), { enabledToolIds: ['read_url'] });
      await reading.wait; // the model has stopped to read the page: the engine is idle, the reply is not done
      const before = [llama.calls.completion.length, [...llama.calls.memory]];
      for (const path of ['/v1/chat/completions', '/v1/run']) {
        const answer = await call(path, path === '/v1/run' ? { type: 'chat', input: HI } : HI);
        expect([answer.status, answer.json().error.type]).toEqual([503, 'busy']);
      }
      expect([llama.calls.completion.length, llama.calls.memory]).toEqual(before);
      page.done({ ok: true, status: 200, text: async () => '<p>Example Domain</p>' });
      await chat;
      expect(shown().at(-1)).toMatchObject({ role: 'assistant', content: 'It is an example page.' });
    } finally {
      globalThis.fetch = realFetch;
    }
    llama.scriptCompletion({ text: 'Hello.' });
    const answer = await call('/v1/chat/completions', HI);
    expect([answer.status, answer.json().choices?.[0].message.content]).toEqual([200, 'Hello.']);
  });

  it('still answers while the chat is being answered by another computer', async () => {
    const { boundary, generationService, id, shown } = await withChat();
    const { providerRegistry } = require('../../../src/services/providers');
    const { OpenAICompatibleProvider } = require('../../../src/services/providers/openAICompatibleProvider');
    const { useRemoteServerStore } = require('../../../src/stores');
    const asked = later();
    const reply = later();
    const desk = new OpenAICompatibleProvider('desk', { endpoint: 'http://192.168.1.50:7878', modelId: 'big' });
    jest.spyOn(desk, 'generate').mockImplementation(async (...args: any[]) => {
      asked.done();
      await reply.wait;
      args[2].onComplete({ content: 'From the computer.', meta: {} });
    });
    providerRegistry.registerProvider('desk', desk);
    useRemoteServerStore.setState({ activeServerId: 'desk', activeRemoteTextModelId: 'big' });
    const chat = generationService.generateResponse(id, shown());
    await asked.wait;
    expect(generationService.getState().isGenerating).toBe(true);
    boundary.llama!.scriptCompletion({ text: 'Hello.' });
    const answer = await call('/v1/chat/completions', HI);
    expect([answer.status, answer.json().choices?.[0].message.content]).toEqual([200, 'Hello.']);
    reply.done();
    await chat;
  });

  it('says it is busy when a chat starts while its model is still loading', async () => {
    const { boundary, generationService, id, shown } = await withChat();
    const { activeModelService } = require('../../../src/services/activeModelService');
    const { llmService } = require('../../../src/services/llm');
    await activeModelService.unloadTextModel(true);
    const loading = later();
    const reading = later();
    let chat: Promise<unknown> = Promise.resolve();
    const realFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => { reading.done(); return loading.wait; }) as any;
    boundary.llama!.scriptCompletions([
      { text: '<tool_call>{"name": "read_url", "arguments": {"url": "https://example.com"}}</tool_call>' },
      { text: 'It is an example page.' },
    ]);
    // The person sends as soon as the app shows the model as loaded: the request is still finishing its load.
    let sent = false;
    const stopWatching = activeModelService.subscribe((info: any) => {
      if (sent || info.text.isLoading || !llmService.isModelLoaded()) return;
      sent = true;
      chat = generationService.generateWithTools(id, shown(), { enabledToolIds: ['read_url'] });
    });
    try {
      const answer = await call('/v1/chat/completions', HI);
      expect([answer.status, answer.json().error?.type]).toEqual([503, 'busy']);
      loading.done({ ok: true, status: 200, text: async () => '<p>Example Domain</p>' });
      await chat;
      expect(shown().at(-1)).toMatchObject({ role: 'assistant', content: 'It is an example page.' });
    } finally {
      stopWatching();
      globalThis.fetch = realFetch;
    }
  });
});

it('writes down a recording sent as a form', async () => {
  const { boundary, fs, docs, useWhisperStore } = await setup();
  fs.seedFile(`${docs}/whisper-models/ggml-base.en.bin`, 148 * 1024 * 1024);
  useWhisperStore.setState({ downloadedModelId: 'base.en', presentModelIds: ['base.en'] });
  boundary.whisper!.setFileTranscript('the quick brown fox');
  const form = (extra: string) => Buffer.concat([
    Buffer.from('--B\r\nContent-Disposition: form-data; name="file"; filename="note.m4a"\r\n\r\n'),
    Buffer.from([0, 255, 13, 10]),
    Buffer.from(`\r\n${extra}--B--\r\n`),
  ]);
  const type = 'multipart/form-data; boundary=B';
  const answer = await call('/v1/audio/transcriptions', undefined, { raw: form(''), type });
  expect([answer.status, answer.status === 200 ? '' : answer.body.toString()]).toEqual([200, '']);
  expect(answer.json()).toMatchObject({ text: 'the quick brown fox', ran_on: { runtime: 'whisper.cpp', device: 'cpu' } });

  boundary.whisper!.setFileTranscript('the quick brown fox');
  const plain = await call('/v1/audio/transcriptions', undefined, {
    raw: form('--B\r\nContent-Disposition: form-data; name="response_format"\r\n\r\ntext\r\n'), type,
  });
  expect(plain.head).toContain('x-ogai-ran-runtime: whisper.cpp');
  expect(plain.body.toString()).toBe('the quick brown fox');
});

it('speaks as WAV and makes clips through Pro, and says so when Pro is off', async () => {
  const { fs, docs, hooks, useAppStore } = await setup();
  expect((await call('/v1/audio/speech', { input: 'hello' })).status).toBe(402);
  expect((await call('/v1/run', { type: 'video', input: { prompt: 'a fox' } })).status).toBe(402);

  hooks.registerHook(hooks.HOOKS.audioVoice, () => ({ name: 'Kokoro', voice: 'af', runtime: 'executorch', loaded: true, missing: null }));
  hooks.registerHook(hooks.HOOKS.audioSynthesize, async () => ({ samples: new Float32Array(2400), sampleRate: 24000 }));
  const spoken = await call('/v1/audio/speech', { input: 'hello' });
  expect(spoken.head).toContain('Content-Type: audio/wav');
  expect(spoken.head).toContain('x-ogai-ran-runtime: executorch');
  expect([spoken.body.toString('latin1', 0, 4), spoken.body.length]).toEqual(['RIFF', 44 + 4800]);

  const videoPath = `${docs}/generated-videos/c.mp4`;
  fs.seedFile(videoPath, 1000);
  useAppStore.setState({ downloadedVideoModels: [{ id: 'wan', name: 'Wan 1.3B' }], activeVideoModelId: 'wan' });
  hooks.registerHook(hooks.HOOKS.videoPlace, () => ({ runtime: 'sd.cpp', device: 'opencl' }));
  hooks.registerHook(hooks.HOOKS.videoMake, async () => ({ clip: { videoPath, width: 480, height: 320, seed: 3 }, device: 'cpu' }));
  const clip = await call('/v1/run', { type: 'video', input: { prompt: 'a fox' } });
  expect(clip.status).toBe(200);
  expect(clip.json()).toMatchObject({ model: 'Wan 1.3B', size: '480x320', ran_on: { device: 'cpu', planned: { device: 'opencl' }, fallback_from: [{ device: 'opencl' }] } });

  const { data } = (await call('/v1/models', undefined, { method: 'GET' })).json();
  expect(data.map((m: any) => m.type).sort()).toEqual(['embed', 'tts', 'video']);
});

it('asks for the key on every path that runs a model', async () => {
  await setup();
  for (const path of ['/v1/run', '/v1/embeddings', '/v1/rerank', '/v1/images/generations', '/v1/audio/transcriptions', '/v1/audio/speech']) {
    expect((await call(path, {}, { key: 'wrong' })).status).toBe(401);
  }
});

it('tells you how to use it at /docs, without a key and without giving one away', async () => {
  await setup();
  const page = await call('/docs', undefined, { method: 'GET', key: 'none' });
  expect(page.status).toBe(200);
  expect(page.head).toContain('Content-Type: text/html');
  const text = page.body.toString();
  for (const type of ['chat', 'image', 'video', 'stt', 'tts', 'embed', 'rerank']) expect(text).toContain(`&quot;type&quot;:&quot;${type}&quot;`);
  expect(text).not.toContain(key);
});
