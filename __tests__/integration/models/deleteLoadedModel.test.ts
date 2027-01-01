/**
 * Deleting a model that is in memory.
 *
 * SPEC: I delete a model I have been chatting with. It leaves memory first and then the phone, so its
 * memory and its space come back at once. It holds for both engines, and also when I have already picked
 * another model that has not loaded yet: the one in memory is the one that must go.
 *
 * Android keeps a deleted file's space until whoever has it open lets go. The fakes are the two native
 * engines, the disk, storage and RAM; the delete goes through the one control both screens use.
 */
import { installNativeBoundary, GB } from '../../harness/nativeBoundary';
import { createDownloadedModel } from '../../utils/factories';

const MB = 1024 * 1024;

async function phone() {
  const boundary = installNativeBoundary({
    llama: true, fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB },
  });
  const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
  registerCoreDownloadProviders();
  const { modelManager } = require('../../../src/services/modelManager');
  const { activeModelService } = require('../../../src/services/activeModelService');
  const { modelResidencyManager } = require('../../../src/services/modelResidency');
  const { modelDownloadService } = require('../../../src/services/modelDownloadService');
  const { uniformDownloadId } = require('../../../src/services/modelDownloadService/uniformId');
  const { hardwareService } = require('../../../src/services/hardware');
  const { llmService } = require('../../../src/services/llm');
  const { liteRTService } = require('../../../src/services/litert');
  const { useAppStore } = require('../../../src/stores');
  const storage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
  await hardwareService.refreshMemoryInfo();
  const dir = modelManager.getModelsDirectory();
  const models = [
    createDownloadedModel({ id: 'lite', engine: 'litert', fileName: 'lite.litertlm', filePath: `${dir}/lite.litertlm`, fileSize: 500 * MB }),
    createDownloadedModel({ id: 'gguf', engine: 'llama', fileName: 'gguf.gguf', filePath: `${dir}/gguf.gguf`, fileSize: 500 * MB }),
  ];
  models.forEach(m => boundary.fs!.seedFile(m.filePath, 500 * MB));
  await storage.setItem('@local_llm/downloaded_models', JSON.stringify(models));
  useAppStore.setState({ downloadedModels: models, activeModelId: null });
  const inMemory = (id: string) => (id === 'lite' ? liteRTService : llmService).isModelLoaded();
  const rnfs = require('react-native-fs');
  const whenDeleted: boolean[] = [];
  const unlink = rnfs.unlink.getMockImplementation?.() ?? rnfs.unlink;
  rnfs.unlink = jest.fn(async (path: string) => {
    const model = models.find(m => m.filePath === path);
    if (model) whenDeleted.push(inMemory(model.id));
    return unlink(path);
  });
  return {
    inMemory, whenDeleted, activeModelService, liteRTService, litert: boundary.litert!, models,
    onDisk: (path: string) => rnfs.exists(path),
    remove: (id: string) => modelDownloadService.remove(uniformDownloadId('text', id)),
    resident: () => modelResidencyManager.isResident('text'),
    state: () => useAppStore.getState(),
  };
}

describe.each([['lite', 'gguf'], ['gguf', 'lite']])('deleting %s while it is in memory', (id, other) => {
  it('takes it out of memory before its file goes', async () => {
    const app = await phone();
    await app.activeModelService.loadTextModel(id);
    expect(app.inMemory(id)).toBe(true);

    await app.remove(id);

    expect(app.whenDeleted).toEqual([false]);
    expect(app.resident()).toBe(false);
    expect(app.state().activeModelId).toBeNull();
    expect(app.state().downloadedModels.map((m: { id: string }) => m.id)).toEqual([other]);
  });

  it('does the same when another model is picked and not loaded yet, and keeps that pick', async () => {
    const app = await phone();
    await app.activeModelService.loadTextModel(id);
    app.activeModelService.selectTextModel(other);

    await app.remove(id);

    expect(app.whenDeleted).toEqual([false]);
    expect(app.inMemory(id)).toBe(false);
    expect(app.state().activeModelId).toBe(other);
  });

  it('leaves it in memory when it is another model that goes', async () => {
    const app = await phone();
    await app.activeModelService.loadTextModel(id);

    await app.remove(other);

    expect(app.inMemory(id)).toBe(true);
    expect(app.state().activeModelId).toBe(id);
  });
});

it('lets a reply finish when another model is deleted while it is being written', async () => {
  const app = await phone();
  await app.activeModelService.loadTextModel('lite');
  await app.liteRTService.prepareConversation('chat', '');
  let words = '';
  app.litert.scriptPartialThenHang('Once');
  const reply = app.liteRTService.generateRaw('Tell me a story', undefined, { onToken: (t: string) => { words += t; } });
  for (let i = 0; i < 50 && !words; i++) await new Promise(resolve => setTimeout(resolve, 10));
  expect(words).toBe('Once');

  await app.remove('gguf');

  expect(app.litert.module.unloadModel).not.toHaveBeenCalled();
  expect(app.litert.module.stopGeneration).not.toHaveBeenCalled();
  app.litert.events.emit('litert_token', ' upon a time');
  app.litert.events.emit('litert_complete', '{}');
  await expect(reply).resolves.toBe('Once upon a time');
});

describe('what LiteRT saved to load a model faster', () => {
  it('goes with the model, after its file', async () => {
    const app = await phone();
    const path = app.models[0].filePath;
    let fileWasThere: boolean | undefined;
    app.litert.module.forgetModelFiles.mockImplementation(async () => { fileWasThere = await app.onDisk(path); });

    await app.remove('lite');

    expect(app.litert.module.forgetModelFiles.mock.calls).toEqual([[path]]);
    expect(fileWasThere).toBe(false);
  });

  it('never stops the delete when it cannot be removed', async () => {
    const app = await phone();
    app.litert.module.forgetModelFiles.mockRejectedValue(new Error('no access'));

    await app.remove('lite');

    expect(app.state().downloadedModels.map((m: { id: string }) => m.id)).toEqual(['gguf']);
  });
});
