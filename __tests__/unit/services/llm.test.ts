/**
 * Chats on a GGUF model: what the app asks OGAI-E's SDK for, and what a person gets back. The real SDK runs; only the
 * phone under it is faked (the engine's native context, the disk, the memory reading, the chip).
 */
import { installNativeBoundary, GB, MB, type InstallOpts, type NativeBoundary } from '../../harness/nativeBoundary';
import { createAssistantMessage, createSystemMessage, createUserMessage } from '../../utils/factories';
import type { Message } from '../../../src/types';

const MODEL = '/models/test.gguf';
const OTHER = '/models/other.gguf';
const PROJECTOR = '/models/mmproj.gguf';
const IPHONE: InstallOpts = { ram: { platform: 'ios', totalBytes: 8 * GB, availBytes: 5 * GB } };
const S24_ULTRA: InstallOpts = { socModel: 'SM8650', deviceHardware: 'qcom' };

type Phone = NativeBoundary & {
  llm: typeof import('../../../src/services/llm').llmService;
  store: typeof import('../../../src/stores/appStore').useAppStore;
};

function phone(opts: InstallOpts = {}): Phone {
  const boundary = installNativeBoundary({ llama: true, fs: true, ...opts });
  for (const file of [MODEL, OTHER]) boundary.fs!.seedFile(file, 500 * MB);
  boundary.fs!.seedFile(PROJECTOR, 200 * MB);
  const { useAppStore } = require('../../../src/stores/appStore');
  const { llmService } = require('../../../src/services/llm');
  return { ...boundary, llm: llmService, store: useAppStore };
}
async function phoneWithModel(opts: InstallOpts = {}, settings: Record<string, unknown> = {}, projector?: string): Promise<Phone> {
  const it = phone(opts);
  await choose(it, settings);
  await it.llm.loadModel(MODEL, projector);
  return it;
}
/** Change settings the way the app does: once the saved ones are back. */
async function choose(p: Phone, settings: Record<string, unknown>): Promise<void> {
  await until(() => p.store.persist.hasHydrated());
  p.store.getState().updateSettings(settings);
}
const loads = (p: Phone) => p.llama!.calls.initLlama;
const asked = (p: Phone, turn = -1) => p.llama!.calls.completion.at(turn)![0] as Record<string, any>;
const hi = [createUserMessage('Hello')];
const withPhoto = (uri: string): Message => ({ ...createUserMessage('What is this?'), attachments: [{ id: 'p', type: 'image', uri }] });
const until = async (ready: () => boolean) => { while (!ready()) await new Promise<void>(next => setImmediate(next)); };

describe('loading a model', () => {
  it('loads the file, and says it is ready', async () => {
    const p = await phoneWithModel();
    expect(loads(p)[0].model).toBe(MODEL);
    expect(p.llm.isModelLoaded()).toBe(true);
    expect(p.llm.getLoadedModelPath()).toBe(MODEL);
  });

  it('says so when the file is gone', async () => {
    const p = phone();
    await expect(p.llm.loadModel('/models/gone.gguf')).rejects.toThrow(/not found/i);
    expect(p.llm.isModelLoaded()).toBe(false);
  });

  it('uses the model in memory when it is asked for again', async () => {
    const p = await phoneWithModel();
    await p.llm.loadModel(MODEL);
    expect(loads(p)).toHaveLength(1);
  });

  it('frees the model in memory before it loads another', async () => {
    const p = await phoneWithModel();
    await p.llm.loadModel(OTHER);
    expect(p.llm.getLoadedModelPath()).toBe(OTHER);
    const context = await p.llama!.module.initLlama.mock.results[0].value;
    expect(context.release.mock.invocationCallOrder[0]).toBeLessThan(p.llama!.module.initLlama.mock.invocationCallOrder[1]);
  });

  it('refuses a model that cannot fit, and keeps the one it had', async () => {
    const p = await phoneWithModel(IPHONE);
    p.fs!.seedFile('/models/huge.gguf', 30 * GB);
    await expect(p.llm.loadModel('/models/huge.gguf')).rejects.toThrow(/memory/i);
    expect(p.llm.getLoadedModelPath()).toBe(MODEL);
    expect(loads(p)).toHaveLength(1);
  });

  it('starts at the context the person chose, in one load', async () => {
    const p = await phoneWithModel({}, { contextLength: 1024 });
    expect(loads(p).map(load => load.n_ctx)).toEqual([1024]);
    expect(p.llm.getPerformanceSettings().contextLength).toBe(1024);
  });

  it("uses the person's threads and batch", async () => {
    const p = await phoneWithModel({}, { nThreads: 6, nBatch: 256 });
    expect(loads(p)[0]).toMatchObject({ n_threads: 6, n_batch: 256 });
  });

  it.each([
    ["TranslateGemma, whose own format takes no chat, loads with Gemma's (OGAM #189)", 'translategemma', "{{ '<start_of_turn>' + content['source_lang_code'] }}", expect.stringContaining('<start_of_turn>')],
    ['any other model keeps its own format', 'gemma-3', "{{ '<start_of_turn>' }}", undefined],
  ])('%s', async (_what, name, own, loadedWith) => {
    const p = phone({ llamaModelInfo: { 'tokenizer.chat_template': own } });
    p.fs!.seedFile(`/models/${name}.gguf`, 500 * MB);
    await p.llm.loadModel(`/models/${name}.gguf`);
    expect(loads(p)[0].chat_template).toEqual(loadedWith);
  });

  it("fails in plain words, keeps the engine's own for the report, and holds nothing", async () => {
    const p = phone();
    p.llama!.scriptInitFailure(true, "unknown model architecture: 'future'");
    await expect(p.llm.loadModel(MODEL)).rejects.toMatchObject({ message: expect.stringMatching(/update the app/i), detail: expect.stringContaining('future') });
    expect(p.llm.isModelLoaded()).toBe(false);
    expect(p.llm.getLoadedModelPath()).toBeNull();
  });
});

describe('where a model runs', () => {
  it('runs on Metal on an iPhone', async () => {
    const p = await phoneWithModel(IPHONE, { inferenceBackend: 'metal', gpuLayers: 99 });
    expect(p.llm.getGpuInfo()).toMatchObject({ gpu: true, gpuBackend: 'Metal' });
  });

  it('runs on the CPU when that is the choice', async () => {
    const p = await phoneWithModel(S24_ULTRA, { inferenceBackend: 'cpu' });
    expect(loads(p)[0]).toMatchObject({ devices: ['CPU'], n_gpu_layers: 0 });
    expect(p.llm.getGpuInfo()).toMatchObject({ gpu: false, gpuBackend: 'CPU' });
    expect(p.llm.getBackendFallbackNotice()).toBeNull();
  });

  it('runs on the NPU of a chip that answers right there', async () => {
    const p = await phoneWithModel(S24_ULTRA, { inferenceBackend: 'htp', gpuLayers: 99 });
    expect(loads(p)[0]).toMatchObject({ devices: ['HTP0', 'CPU'], n_gpu_layers: 99 });
    expect(p.llm.getGpuInfo().gpu).toBe(true);
  });

  it('a GPU that will not load gives way to the CPU, and the person is told', async () => {
    const p = phone(S24_ULTRA);
    await choose(p, { inferenceBackend: 'opencl', gpuLayers: 99 });
    p.llama!.scriptGpuInitFailure();
    await p.llm.loadModel(MODEL);
    expect(p.llm.isModelLoaded()).toBe(true);
    expect(p.llm.getGpuInfo().gpu).toBe(false);
    expect(p.llm.getBackendFallbackNotice()).toMatch(/CPU/);
  });

  it('a GPU choice saved earlier loads on the CPU where the engine has no GPU', async () => {
    const p = phone(S24_ULTRA);
    await choose(p, { inferenceBackend: 'opencl', gpuLayers: 99 });
    p.llama!.scriptNoGpuDriver();
    await p.llm.loadModel(MODEL);
    expect(loads(p).at(-1)).toMatchObject({ devices: ['CPU'], n_gpu_layers: 0 });
  });
});

describe('what a model can do', () => {
  it('sees photos once its projector is loaded', async () => {
    const p = await phoneWithModel({ llamaVision: true }, {}, PROJECTOR);
    expect(p.llm.supportsVision()).toBe(true);
    expect(p.llm.getMultimodalSupport()).toEqual({ vision: true, audio: false });
  });

  it('still chats without its projector', async () => {
    const p = await phoneWithModel({ llamaVision: false }, {}, '/models/gone-mmproj.gguf');
    expect(p.llm.isModelLoaded()).toBe(true);
    expect(p.llm.supportsVision()).toBe(false);
  });

  it('takes tools when its chat format does, and thinks when its format writes thinking', async () => {
    const thinker = await phoneWithModel();
    expect([thinker.llm.supportsToolCalling(), thinker.llm.supportsThinking()]).toEqual([true, true]);
    const plain = await phoneWithModel({ llamaChatTemplate: '[INST] {{ content }} [/INST]' });
    expect(plain.llm.supportsThinking()).toBe(false);
  });

  it.each(['<|channel>thought', '<|channel|>analysis'])('knows a model thinks from %s in its chat format', async template => {
    expect((await phoneWithModel({ llamaChatTemplate: template })).llm.supportsThinking()).toBe(true);
  });

  it.each([[false, true], [true, false]])('reads pictures on the GPU of an iPhone, not in the simulator (simulator: %s)', async (isEmulator, onGpu) => {
    const p = phone(IPHONE);
    await choose(p, {});
    p.store.getState().setDeviceInfo({ ...p.store.getState().deviceInfo, totalMemory: 8 * GB, isEmulator } as never);
    await p.llm.loadModel(MODEL, PROJECTOR);
    const context = await p.llama!.module.initLlama.mock.results[0].value;
    expect(context.initMultimodal).toHaveBeenCalledWith(expect.objectContaining({ use_gpu: onGpu }));
  });

  it('nothing is loaded: it can do nothing', () => {
    const { llm } = phone();
    expect([llm.supportsVision(), llm.supportsToolCalling(), llm.supportsThinking(), llm.getMultimodalSupport()]).toEqual([false, false, false, null]);
  });
});

describe('a reply', () => {
  it('needs a model', async () => {
    await expect(phone().llm.generateResponse(hi)).rejects.toThrow('No model loaded');
  });

  it('streams as it is written, and comes back whole', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Hello World' });
    const streamed: string[] = [];
    const onComplete = jest.fn();
    const reply = await p.llm.generateResponse(hi, { onStream: ({ content }) => { if (content) streamed.push(content); }, onComplete });
    expect(reply).toBe('Hello World');
    expect(streamed.length).toBeGreaterThan(1);
    expect(streamed.join('')).toBe('Hello World');
    expect(onComplete).toHaveBeenCalledWith({ content: 'Hello World', reasoningContent: '' });
    expect(p.llm.getPerformanceStats().lastTokenCount).toBe(8);
  });

  it('keeps its thinking apart from its answer', async () => {
    const p = await phoneWithModel({}, { thinkingEnabled: true });
    p.llama!.scriptCompletion({ text: 'Paris.', reasoning: 'France, so' });
    const seen = { answer: '', thinking: '' };
    const onComplete = jest.fn();
    await p.llm.generateResponse(hi, { onStream: t => { seen.answer += t.content ?? ''; seen.thinking += t.reasoningContent ?? ''; }, onComplete });
    expect(seen).toEqual({ answer: 'Paris.', thinking: 'France, so' });
    expect(onComplete).toHaveBeenCalledWith({ content: 'Paris.', reasoningContent: 'France, so' });
  });

  it('does not think when the switch is off, or when the caller says no', async () => {
    const p = await phoneWithModel({}, { thinkingEnabled: false });
    await p.llm.generateResponse(hi);
    expect(asked(p)).toMatchObject({ enable_thinking: false, reasoning_format: 'none' });
    p.store.getState().updateSettings({ thinkingEnabled: true });
    await p.llm.generateResponse(hi, { disableThinking: true });
    expect(asked(p).enable_thinking).toBe(false);
  });

  it("uses the person's settings, with the whole chat in order", async () => {
    const p = await phoneWithModel({}, { temperature: 0.2, maxTokens: 321, topP: 0.5 });
    await p.llm.generateResponse([createSystemMessage('Be kind.'), createUserMessage('One'), createAssistantMessage('Two'), createUserMessage('Three')]);
    expect(asked(p)).toMatchObject({ temperature: 0.2, n_predict: 321, top_p: 0.5 });
    expect(asked(p).messages.map((m: any) => [m.role, m.content])).toEqual([
      ['system', 'Be kind.'], ['user', 'One'], ['assistant', 'Two'], ['user', 'Three'],
    ]);
  });

  it('shows the model a photo, and skips one whose file is gone', async () => {
    const p = await phoneWithModel({ llamaVision: true }, {}, PROJECTOR);
    p.fs!.seedFile('/photos/here.jpg', MB);
    await p.llm.generateResponse([withPhoto('file:///photos/here.jpg')]);
    expect(JSON.stringify(asked(p).messages)).toContain('file:///photos/here.jpg');
    await p.llm.generateResponse([withPhoto('file:///photos/gone.jpg')]);
    expect(JSON.stringify(asked(p).messages)).not.toContain('gone.jpg');
    expect(JSON.stringify(asked(p).messages)).toContain('What is this?');
  });

  it('still shows the model an older photo after an app update moved the app folder', async () => {
    const p = await phoneWithModel({ llamaVision: true }, {}, PROJECTOR);
    p.fs!.seedFile(`${p.fs!.DocumentDirectoryPath}/photos/old.jpg`, MB);
    await p.llm.generateResponse([withPhoto('file:///var/mobile/Containers/Data/Application/OLD/Documents/photos/old.jpg')]);
    expect(JSON.stringify(asked(p).messages)).toContain(`file://${p.fs!.DocumentDirectoryPath}/photos/old.jpg`);
  });

  it('sends no photo to a model that cannot see', async () => {
    const p = await phoneWithModel();
    p.fs!.seedFile('/photos/here.jpg', MB);
    await p.llm.generateResponse([withPhoto('file:///photos/here.jpg')]);
    expect(JSON.stringify(asked(p).messages)).not.toContain('here.jpg');
  });

  it('is one at a time', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Hello World', pauseAfter: 'Hello' });
    const first = p.llm.generateResponse(hi);
    await expect(p.llm.generateResponse(hi)).rejects.toThrow('Generation already in progress');
    expect(p.llm.isCurrentlyGenerating()).toBe(true);
    await until(() => p.llama!.calls.completion.length === 1);
    p.llama!.releaseStream();
    await expect(first).resolves.toBe('Hello World');
    expect(p.llm.isCurrentlyGenerating()).toBe(false);
  });

  it('stops when asked, keeps what was written, and is ready for the next', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Hello World', pauseAfter: 'Hello' });
    let streamed = '';
    const first = p.llm.generateResponse(hi, { onStream: ({ content }) => { streamed += content ?? ''; } });
    await until(() => streamed === 'Hello');
    await p.llm.stopGeneration();
    expect(p.llm.isCurrentlyGenerating()).toBe(false);
    await expect(first).resolves.toBe('Hello');
    p.llama!.scriptCompletion({ text: 'Again.' });
    await expect(p.llm.generateResponse(hi)).resolves.toBe('Again.');
  });

  it('says the context is full, so the chat can be shortened', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: '', completionMeta: { context_full: true, stopped_eos: false } });
    await expect(p.llm.generateResponse(hi)).rejects.toThrow('Context is full');
  });

  it('keeps the words of a reply and of a summary that filled the context, and marks the reply cut off', async () => {
    const p = await phoneWithModel();
    const full = { text: 'Once upon a', completionMeta: { context_full: true, stopped_eos: false } };
    p.llama!.scriptCompletion(full);
    await expect(p.llm.generateResponse(hi)).resolves.toBe('Once upon a');
    expect(p.llm.getPerformanceStats().lastTruncated).toBe(true);
    p.llama!.scriptCompletion(full);
    await expect(p.llm.generateWithMaxTokens(hi, 64)).resolves.toBe('Once upon a');
  });

  it.each([
    ['cut at the token limit', { stopped_eos: false, stopped_limit: 1 }, { lastTruncated: true, lastEndedEarly: false }],
    ['ended by a chip that failed', { stopped_eos: false, stopped_limit: 0 }, { lastTruncated: false, lastEndedEarly: true }],
    ['finished', {}, { lastTruncated: false, lastEndedEarly: false }],
  ])('knows a reply that was %s', async (_how, completionMeta, stats) => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Some words', completionMeta });
    await p.llm.generateResponse(hi);
    expect(p.llm.getPerformanceStats()).toMatchObject(stats);
  });

  it('that fails leaves the model free for the next', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ throwMessage: 'gen error' });
    await expect(p.llm.generateResponse(hi)).rejects.toThrow('gen error');
    expect(p.llm.isCurrentlyGenerating()).toBe(false);
    p.llama!.scriptCompletion({ text: 'Fine now.' });
    await expect(p.llm.generateResponse(hi)).resolves.toBe('Fine now.');
  });
});

describe('a reply with tools', () => {
  const tools = [{ type: 'function', function: { name: 'web_search' } }];

  it('returns the calls the model made, ready to run', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"query":"weather"}' } }] as any });
    const { toolCalls, interrupted } = await p.llm.generateResponseWithTools(hi, { tools });
    expect(toolCalls).toEqual([expect.objectContaining({ name: 'web_search', arguments: { query: 'weather' } })]);
    expect(interrupted).toBe(false);
    expect(asked(p)).toMatchObject({ tools, tool_choice: 'auto' });
  });

  it('says a stopped turn was stopped, so the tool loop does not write another', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Hello', holdBeforeStream: true });
    const turn = p.llm.generateResponseWithTools(hi, { tools });
    await until(() => p.llama!.calls.completion.length === 1);
    await p.llm.stopGeneration();
    await expect(turn).resolves.toMatchObject({ toolCalls: [], interrupted: true });
  });
});

describe('a side job', () => {
  // Gemma 4 E2B on an iPhone, 2026-12-25: with thinking left to the template it wrote only this.
  const GEMMA_THOUGHT = '<|channel>thought\nThinking Process:\n\n1.  **Analyze the Request:** The user wants `search_memory`';

  it('is capped, asks for no thinking, and leaves the shown speed alone', async () => {
    const p = await phoneWithModel({}, { thinkingEnabled: true });
    p.llama!.scriptCompletion({ text: 'The secret word is PELICAN.', thinkingText: GEMMA_THOUGHT });
    await expect(p.llm.generateWithMaxTokens(hi, 64)).resolves.toBe('The secret word is PELICAN.');
    expect(asked(p).n_predict).toBe(64);
    expect(p.llm.getPerformanceStats().lastTokenCount).toBe(0);
  });

  it('returns only the answer of a model that thinks anyway, and nothing when it never answered', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: `${GEMMA_THOUGHT}<channel|>none` });
    await expect(p.llm.generateWithMaxTokens(hi, 64)).resolves.toBe('none');
    p.llama!.scriptCompletion({ text: GEMMA_THOUGHT });
    await expect(p.llm.generateWithMaxTokens(hi, 64)).resolves.toBe('');
  });

  it('carries on from words already written', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: ' and then home.' });
    await expect(p.llm.continueAfter(hi, 'We went out', 32)).resolves.toBe('and then home.');
    expect(JSON.stringify(asked(p))).toContain('We went out');
  });
});

describe('letting a model go', () => {
  it('forgets it', async () => {
    const p = await phoneWithModel();
    await p.llm.unloadModel();
    expect([p.llm.isModelLoaded(), p.llm.getLoadedModelPath(), p.llm.getGpuInfo().gpu, p.llm.supportsVision()]).toEqual([false, null, false, false]);
    await expect(p.llm.unloadModel()).resolves.toBeUndefined();
  });

  it('stops the reply first, and never frees the model under it', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptCompletion({ text: 'Hello World', pauseAfter: 'Hello' });
    const context = await p.llama!.module.initLlama.mock.results[0].value;
    let writing = true;
    const reply = p.llm.generateResponse(hi).finally(() => { writing = false; });
    context.release.mockImplementation(async () => { if (writing) throw new Error('freed under a reply'); });
    await until(() => p.llama!.calls.completion.length === 1);
    await p.llm.unloadModel();
    await reply;
    expect(context.release).toHaveBeenCalledTimes(1);
  });

  it('takes no new reply while it is going', async () => {
    const p = await phoneWithModel();
    const going = p.llm.unloadModel();
    await until(() => !p.llm.isContextUsable());
    await expect(p.llm.generateWithMaxTokens(hi, 16)).rejects.toThrow('No model loaded');
    await going;
    expect(p.llama!.calls.completion).toHaveLength(0);
  });
});

describe('counting and clearing', () => {
  it('counts the tokens of a text with the loaded model', async () => {
    const p = await phoneWithModel();
    p.llama!.scriptTokenCount(42);
    await expect(p.llm.getTokenCount('some text')).resolves.toBe(42);
    await expect(phone().llm.getTokenCount('some text')).rejects.toThrow('No model loaded');
  });

  it('says how full the chat is', async () => {
    const p = await phoneWithModel({}, { contextLength: 1000 });
    p.llama!.scriptTokenCount(250);
    await expect(p.llm.getContextDebugInfo(hi)).resolves.toMatchObject({ estimatedTokens: 250, maxContextLength: 1000, contextUsagePercent: 25 });
  });

  it('reads the chat again after a clear, but never clears under a reply', async () => {
    const p = await phoneWithModel();
    await p.llm.generateResponse(hi);
    await p.llm.clearKVCache();
    expect(p.llama!.calls.clearCache).toHaveLength(1);
    p.llama!.scriptCompletion({ text: 'Hello World', pauseAfter: 'Hello' });
    const reply = p.llm.generateResponse(hi);
    await p.llm.clearKVCache();
    expect(p.llama!.calls.clearCache).toHaveLength(1);
    await until(() => p.llama!.calls.completion.length === 2);
    p.llama!.releaseStream();
    await reply;
  });
});
