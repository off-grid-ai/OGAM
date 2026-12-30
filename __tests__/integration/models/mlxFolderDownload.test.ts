/**
 * An MLX model is a folder of files. It downloads, registers, loads and goes away as one model.
 *
 * Real: startModelDownload, modelManager, the stores, the load gateway. Faked: the phone (modelManagerDevice).
 */
import { installModelManagerDevice, type ModelManagerDevice } from '../../harness/modelManagerDevice';

const REPO = 'mlx-community/Qwen3.5-0.8B-MLX-4bit';
const FOLDER = 'mlx-community_Qwen3.5-0.8B-MLX-4bit';
const url = (name: string) => `https://huggingface.co/${REPO}/resolve/main/${name}`;
const part = (name: string, size: number) => ({ name: `${FOLDER}/${name}`, size, downloadUrl: url(name) });
const FILE = {
  name: `${FOLDER}/model.safetensors`, size: 5_500_000, quantization: 'MLX 4-bit', downloadUrl: url('model.safetensors'), liteRTVision: true,
  parts: [part('model.safetensors', 5_000_000), part('config.json', 200_000), part('processor_config.json', 300_000)],
} as any;

let device: ModelManagerDevice;
let useAppStore: typeof import('../../../src/stores').useAppStore;

beforeEach(async () => {
  device = await installModelManagerDevice();
  ({ useAppStore } = require('../../../src/stores'));
});

/** Finishes each transfer as it starts, as the phone does one after another. */
async function download(): Promise<void> {
  // Settles when the whole model is in, so it is not waited for here.
  const done = require('../../../src/services/startModelDownload').startModelDownload(REPO, FILE, {}).catch(() => {});
  for (const { name, size } of [...FILE.parts.slice(1), FILE.parts[0]]) {
    await device.settle();
    const row = device.nativeRows().find(candidate => candidate.fileName === name && candidate.status !== 'completed');
    if (!row) throw new Error(`${name} was not asked for`);
    await device.finishDownload(row.downloadId, size);
  }
  await done;
  await device.settle();
}

const model = () => useAppStore.getState().downloadedModels.find(candidate => candidate.fileName === FILE.name) as any;

it('registers one MLX model with every file in its folder', async () => {
  await download();
  expect(model()).toMatchObject({ engine: 'mlx', name: 'Qwen3.5-0.8B-MLX-4bit', liteRTVision: true, fileSize: 5_500_000 });
  expect(model().filePath).toBe(`${device.modelsDir}/${FILE.name}`);
  for (const { name } of FILE.parts) expect(await device.fs.module.exists(`${device.modelsDir}/${name}`)).toBe(true);
});

it('is the same model after a restart', async () => {
  await download();
  const [restored] = await device.modelManager.getDownloadedModels();
  expect(restored).toMatchObject({ engine: 'mlx', filePath: `${device.modelsDir}/${FILE.name}`, liteRTVision: true });
});

it('deleting it removes the whole folder', async () => {
  await download();
  await device.modelManager.deleteModel(model().id);
  for (const { name } of FILE.parts) expect(await device.fs.module.exists(`${device.modelsDir}/${name}`)).toBe(false);
});
