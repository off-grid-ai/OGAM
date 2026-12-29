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
async function openChat(message: string, id = `${REPO}/${FILE}`) {
  d = await launchGeneration({ load: false, localModel: false, extraModels: [] });
  const { InteractionManager } = require('react-native');
  InteractionManager.runAfterInteractions = (cb: () => void) => { cb(); return { then: (r?: () => void) => r?.(), done: () => {}, cancel: () => {} }; };
  const filePath = `${d.boundary.fs!.DocumentDirectoryPath}/models/${FILE}`;
  d.boundary.fs!.seedFile(filePath, 500 * 1024 * 1024);
  const { createDownloadedModel } = require('../../utils/factories');
  const model = createDownloadedModel({ id, name: 'Qwen3 4B', filePath, fileName: FILE, fileSize: 500 * 1024 * 1024 });
  d.useAppStore.getState().addDownloadedModel(model);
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
  const chat = await openChat(DAMAGED, 'local_import/mine');
  expect(chat.labels()).toEqual(['Choose another model', 'Cancel']);
});

it('an engine that would not start is not blamed on the file', async () => {
  const chat = await openChat('llama_init_from_model: failed to initialize the context: backend');
  expect(chat.labels()).not.toContain('Download again');
});
