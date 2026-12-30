/**
 * A chat model that will not open because of its file gives the next step on the sheet.
 *
 * Real: the chat screen's load action, activeModelService, llmService, the broken-model sheet, modelManager,
 * startModelDownload, the stores, the Hugging Face listing. Faked (device and network): llama.rn, the
 * filesystem, RAM, the download module (harness/nativeBoundary), Hugging Face's API (harness/hfModelApiServer).
 */
import { launchGeneration, type GenerationDevice } from '../../harness/generationDevice';
import { serveHfModelApi, type HfModelApiServer } from '../../harness/hfModelApiServer';

const REPO = 'unsloth/Qwen3-4B-GGUF';
const FILE = 'Qwen3-4B-Q4_K_M.gguf';
const DAMAGED = "llama_model_load: error loading model: tensor 'blk.0' data is not within the file bounds, model is corrupted or incomplete";

(globalThis as any).requestAnimationFrame = (cb: (time: number) => void) => { cb(0); return 0; };

let d: GenerationDevice;
let hf: HfModelApiServer;
afterEach(() => hf?.restore());

/** The chat with one downloaded model that llama.cpp refuses with `message`; returns the sheet it shows. */
async function openChat(
  message: string,
  { file = FILE, id = `${REPO}/${file}`, record = {} }: { file?: string; id?: string; record?: object } = {},
) {
  d = await launchGeneration({ load: false, localModel: false, extraModels: [] });
  const { InteractionManager } = require('react-native');
  InteractionManager.runAfterInteractions = (cb: () => void) => { cb(); return { then: (r?: () => void) => r?.(), done: () => {}, cancel: () => {} }; };
  const filePath = `${d.boundary.fs!.DocumentDirectoryPath}/models/${file}`;
  d.boundary.fs!.seedFile(filePath, 500 * 1024 * 1024);
  const { createDownloadedModel } = require('../../utils/factories');
  const model = createDownloadedModel({ id, name: 'Qwen3 4B', filePath, fileName: file, fileSize: 500 * 1024 * 1024 });
  Object.assign(model, record);
  d.useAppStore.getState().addDownloadedModel(model);
  await require('@react-native-async-storage/async-storage').setItem('@local_llm/downloaded_models', JSON.stringify([model]));
  d.activeModelService.selectTextModel(id);
  d.boundary.llama!.scriptInitFailure(true, message);
  const seen = { alert: null as any, selector: false };
  const { initiateModelLoad } = require('../../../src/screens/ChatScreen/useChatModelActions');
  await initiateModelLoad({
    activeModel: model, activeModelId: id, activeConversationId: d.conversationId, isStreaming: false,
    settings: { showGenerationDetails: false }, clearStreamingMessage: () => {},
    createConversation: d.useChatStore.getState().createConversation, addMessage: d.useChatStore.getState().addMessage,
    setIsModelLoading: () => {}, setLoadingModel: () => {}, setSupportsVision: () => {},
    setShowModelSelector: (v: boolean) => { seen.selector = v; }, setAlertState: (a: any) => { seen.alert = a; },
    modelLoadStartTimeRef: { current: null },
  } as any, false);
  const press = (text: string) => seen.alert.buttons.find((b: any) => b.text === text).onPress();
  const labels = () => (seen.alert.buttons ?? []).map((b: any) => b.text);
  const row = () => Object.values(require('../../../src/stores/downloadStore').useDownloadStore.getState().downloads)[0] as any;
  return { seen, press, labels, row, listed: () => d.useAppStore.getState().downloadedModels.map((m: any) => m.id) };
}

const until = async (done: () => unknown) => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  expect(done()).toBeTruthy();
};

it('a damaged file is downloaded again in one tap: the old copy goes and a new download starts', async () => {
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: FILE, size: 600 * 1024 * 1024 }] } });
  const chat = await openChat(DAMAGED);
  expect(chat.labels()).toEqual(['Download again', 'Choose another model', 'Cancel']);

  chat.press('Download again');
  await until(() => chat.row());
  expect(chat.row()).toMatchObject({ modelId: REPO, fileName: FILE });
  expect(chat.listed()).toEqual([]);
});

it('with no answer from Hugging Face the model stays, and the sheet says to try again', async () => {
  hf = serveHfModelApi({ status: 503 });
  const chat = await openChat(DAMAGED);

  chat.press('Download again');
  await until(() => /download it again/.test(chat.seen.alert?.title ?? ''));
  expect(chat.listed()).toEqual([`${REPO}/${FILE}`]);
  expect(chat.row()).toBeUndefined();
});

it('a kind of model this engine cannot run offers another model, not the same file again', async () => {
  const chat = await openChat("llama_model_load: error loading model: unknown model architecture: 'k2-horizon'");
  expect(chat.labels()).toEqual(['Choose another model', 'Cancel']);
  chat.press('Choose another model');
  expect(chat.seen.selector).toBe(true);
});

it('a damaged file you added yourself has no repo to fetch from, so it offers another model', async () => {
  const chat = await openChat(DAMAGED, { id: 'local_import/mine' });
  expect(chat.labels()).toEqual(['Choose another model', 'Cancel']);
});

it('an engine that would not start is not blamed on the file', async () => {
  const chat = await openChat('llama_init_from_model: failed to initialize the context: backend');
  expect(chat.labels()).not.toContain('Download again');
});

it('a split model with a part gone offers the same fresh copy', async () => {
  const first = 'Qwen3-4B-Q4_K_M-00001-of-00002.gguf';
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: first, size: 600 * 1024 * 1024 }, { path: first.replace('00001-of', '00002-of'), size: 600 * 1024 * 1024 }] } });
  const chat = await openChat('', { file: first });
  expect(chat.labels()).toEqual(['Download again', 'Choose another model', 'Cancel']);
});

it('the fresh copy comes from the revision the model came from', async () => {
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: FILE, size: 600 * 1024 * 1024 }] } });
  const chat = await openChat(DAMAGED, { record: { origin: { repoId: REPO, revision: 'abc123' } } });
  chat.press('Download again');
  await until(() => chat.row());
  expect(hf.requests.some(url => url.includes('/tree/abc123'))).toBe(true);
  expect(hf.requests.every(url => url.includes('abc123'))).toBe(true);
});

/** A phone holding one damaged model, driven to the finished download. */
async function phoneWith({ file = FILE, record = (_dir: string) => ({}) }: { file?: string; record?: (modelsDir: string) => object } = {}) {
  const phone = await require('../../harness/modelManagerDevice').installModelManagerDevice();
  const { createDownloadedModel } = require('../../utils/factories');
  const model = createDownloadedModel({
    id: `${REPO}/${file}`, name: 'Qwen3 4B', filePath: `${phone.modelsDir}/${file}`, fileName: file, fileSize: 500 * 1024 * 1024, ...record(phone.modelsDir),
  });
  phone.fs.seedFile(model.filePath, 500 * 1024 * 1024);
  await phone.seedRegistry([model]);
  const { useAppStore } = require('../../../src/stores');
  useAppStore.getState().setDownloadedModels([model]);
  require('../../../src/services/modelDownloadService/registerProviders').registerCoreDownloadProviders();
  return {
    phone, model,
    tapDownloadAgain: (code: string) => {
      const sheet = require('../../../src/services/brokenModel').brokenModelAlert({ code }, model, { setAlertState: () => {} });
      sheet.buttons.find((b: any) => b.text === 'Download again').onPress();
    },
    retry: () => require('../../../src/services/modelDownloadService').modelDownloadService.retry(`text:${model.id}`),
    row: () => require('../../../src/stores/downloadStore').useDownloadStore.getState().downloads[model.id],
    listed: () => useAppStore.getState().downloadedModels.find((m: any) => m.id === model.id),
  };
}

it.each([['at once', false], ['after a Retry', true]])('the projector stays and is linked to the fresh copy when the repo no longer ships one (%s)', async (_name, failsFirst) => {
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: FILE, size: 600 * 1024 * 1024 }] } });
  const { phone, model, tapDownloadAgain, retry, row, listed } = await phoneWith({
    record: dir => ({ mmProjPath: `${dir}/Qwen3-4B-mmproj-F16.gguf`, mmProjFileName: 'mmproj-F16.gguf', mmProjFileSize: 1024 * 1024 }),
  });
  phone.fs.seedFile(model.mmProjPath, 1024 * 1024);
  tapDownloadAgain('model_file_damaged');
  await until(() => phone.nativeRows().length > 0);
  expect(await phone.fs.exists(model.filePath)).toBe(false);
  if (failsFirst) {
    await phone.failDownload(phone.nativeRows()[0].downloadId, 'The network connection was lost.');
    await until(() => row()?.status === 'failed');
    await retry();
    await until(() => row()?.status !== 'failed');
  }

  await phone.finishDownload(row().downloadId, 600 * 1024 * 1024);
  await until(() => listed()?.mmProjPath === model.mmProjPath);
  expect(await phone.fs.exists(model.mmProjPath)).toBe(true);
});

it('a damaged file that cannot be removed is not taken for the new copy: the model stays and the sheet says so', async () => {
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: FILE, size: 600 * 1024 * 1024 }] } });
  const chat = await openChat(DAMAGED);
  d.boundary.fs!.module.unlink.mockRejectedValue(new Error('EBUSY'));
  chat.press('Download again');
  await until(() => /couldn't be removed/.test(chat.seen.alert?.message ?? ''));
  expect(chat.listed()).toEqual([`${REPO}/${FILE}`]);
  expect(chat.row()).toBeUndefined();
});

it('of two files with one name in the repo, the fresh copy is the one the model came from', async () => {
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: `small/${FILE}`, size: 100 * 1024 * 1024 }, { path: `big/${FILE}`, size: 600 * 1024 * 1024 }] } });
  const chat = await openChat(DAMAGED, { record: { origin: { repoId: REPO, revision: 'main', path: `big/${FILE}` } } });
  chat.press('Download again');
  await until(() => chat.row());
  expect(chat.row().totalBytes).toBe(600 * 1024 * 1024);
});

it('when a later part of the fresh copy fails, its row stays with Retry: the old model is already gone', async () => {
  const first = 'Qwen3-4B-Q4_K_M-00001-of-00002.gguf';
  const size = 600 * 1024 * 1024;
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: first, size }, { path: first.replace('00001-of', '00002-of'), size }] } });
  const { phone, model, tapDownloadAgain, retry, row, listed } = await phoneWith({ file: first });
  tapDownloadAgain('model_file_damaged');
  await until(() => phone.nativeRows().length > 0);
  await phone.failDownload(phone.nativeRows()[0].downloadId, 'The network connection was lost.');
  await until(() => row()?.status === 'failed');
  expect(listed()).toBeUndefined();

  const before = phone.nativeRows().map((r: any) => r.downloadId);
  await retry();
  await until(() => phone.nativeRows().some((r: any) => !before.includes(r.downloadId)));
  expect(row().modelKey).toBe(model.id);
});

it('with the first part already gone, the parts left behind are not reused in the fresh copy', async () => {
  const first = 'Qwen3-4B-Q4_K_M-00001-of-00002.gguf';
  const second = first.replace('00001-of', '00002-of');
  const size = 600 * 1024 * 1024;
  hf = serveHfModelApi({ repos: { [REPO]: [{ path: first, size }, { path: second, size }] } });
  const { phone, model, tapDownloadAgain } = await phoneWith({ file: first });
  phone.fs.seedFile(`${phone.modelsDir}/${second}`, size);
  await phone.fs.module.unlink(model.filePath);
  tapDownloadAgain('model_file_damaged');
  await until(() => phone.nativeRows().length > 0);
  expect(phone.nativeRows()[0].fileName).toBe(second);
  expect(await phone.fs.exists(`${phone.modelsDir}/${second}`)).toBe(false);
});
