/**
 * Download Helpers Unit Tests
 *
 * Tests for the low-level helpers in modelManager/downloadHelpers.ts:
 * - getOrphanedTextFiles      — tracks both filePath and mmProjPath
 * - getOrphanedImageDirs      — CoreML nested-path detection avoids false positives
 */

import RNFS from 'react-native-fs';
import {
  getOrphanedTextFiles,
  getOrphanedImageDirs,
} from '../../../src/services/modelManager/downloadHelpers';
import { DownloadedModel, ONNXImageModel } from '../../../src/types';

const mockedRNFS = RNFS as jest.Mocked<typeof RNFS>;

const MODELS_DIR = '/mock/documents/models';
const IMAGE_MODELS_DIR = '/mock/documents/image_models';

// ============================================================================
// Helpers
// ============================================================================

function makeDownloadedModel(overrides: Partial<DownloadedModel> = {}): DownloadedModel {
  return {
    id: 'model-1',
    name: 'Model',
    author: 'test',
    filePath: `${MODELS_DIR}/model.gguf`,
    fileName: 'model.gguf',
    fileSize: 4_000_000_000,
    quantization: 'Q4_K_M',
    downloadedAt: new Date().toISOString(),
    engine: 'llama',
    ...overrides,
  } as DownloadedModel;
}

function makeImageModel(overrides: Partial<ONNXImageModel> = {}): ONNXImageModel {
  return {
    id: 'img-1',
    name: 'Image Model',
    description: 'Test',
    modelPath: `${IMAGE_MODELS_DIR}/img-1`,
    downloadedAt: new Date().toISOString(),
    size: 2_000_000_000,
    ...overrides,
  };
}

function makeRNFSFile(name: string, path: string, size: number | string = 1000) {
  return { name, path, size, isFile: () => true, isDirectory: () => false } as any;
}

function makeRNFSDir(name: string, path: string) {
  return { name, path, size: 0, isFile: () => false, isDirectory: () => true } as any;
}

// ============================================================================
// getOrphanedTextFiles
// ============================================================================

describe('getOrphanedTextFiles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns empty array when models directory does not exist', async () => {
    mockedRNFS.exists.mockResolvedValue(false);

    const result = await getOrphanedTextFiles(MODELS_DIR, () => Promise.resolve([]));

    expect(result).toEqual([]);
    expect(RNFS.readDir).not.toHaveBeenCalled();
  });

  it('returns empty array when directory is empty', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([]);

    const result = await getOrphanedTextFiles(MODELS_DIR, () => Promise.resolve([]));

    expect(result).toEqual([]);
  });

  it('flags files not tracked by any model', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('orphan.gguf', `${MODELS_DIR}/orphan.gguf`, 2000),
    ]);

    const result = await getOrphanedTextFiles(MODELS_DIR, () => Promise.resolve([]));

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('orphan.gguf');
    expect(result[0].path).toBe(`${MODELS_DIR}/orphan.gguf`);
    expect(result[0].size).toBe(2000);
  });

  it('does not flag files tracked as model filePath', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('model.gguf', `${MODELS_DIR}/model.gguf`),
    ]);
    const modelsGetter = () => Promise.resolve([
      makeDownloadedModel({ filePath: `${MODELS_DIR}/model.gguf` }),
    ]);

    const result = await getOrphanedTextFiles(MODELS_DIR, modelsGetter);

    expect(result).toHaveLength(0);
  });

  const makeModelWithMmProj = () => Promise.resolve([
    makeDownloadedModel({
      filePath: `${MODELS_DIR}/model.gguf`,
      mmProjPath: `${MODELS_DIR}/mmproj.gguf`,
      engine: 'llama',
    }),
  ]);

  it('does not flag files tracked as model mmProjPath', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('mmproj.gguf', `${MODELS_DIR}/mmproj.gguf`),
    ]);

    const result = await getOrphanedTextFiles(MODELS_DIR, makeModelWithMmProj);

    expect(result).toHaveLength(0);
  });

  it('never calls an in-use vision projector orphaned when its stored path or engine field is stale', async () => {
    // On device: a reinstall moves the app container, so the stored mmProjPath names an old path,
    // and older entries carry no engine field. The projector is still the model's: deleting it
    // would break image reading.
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('qwen3.5-0.8b.gguf', `${MODELS_DIR}/qwen3.5-0.8b.gguf`),
      makeRNFSFile('qwen3.5-0.8b-mmproj.gguf', `${MODELS_DIR}/qwen3.5-0.8b-mmproj.gguf`),
    ]);
    const stale = '/var/mobile/Containers/Data/Application/OLD-UUID/Documents/models';
    const result = await getOrphanedTextFiles(MODELS_DIR, async () => [{
      id: 'qwen', name: 'Qwen 3.5 0.8B', author: 'qwen', fileName: 'qwen3.5-0.8b.gguf',
      filePath: `${stale}/qwen3.5-0.8b.gguf`, mmProjPath: `${stale}/qwen3.5-0.8b-mmproj.gguf`,
      fileSize: 1, quantization: 'Q4', downloadedAt: '',
    } as never]);

    expect(result).toEqual([]);
  });

  it('never calls a model\'s later split parts or its MTP head orphaned (hand test 7)', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf', `${MODELS_DIR}/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf`),
      makeRNFSFile('qwen2.5-7b-instruct-q4_k_m-00002-of-00002.gguf', `${MODELS_DIR}/qwen2.5-7b-instruct-q4_k_m-00002-of-00002.gguf`),
      makeRNFSFile('gemma-4-E4B-it-Q4_K_M.gguf', `${MODELS_DIR}/gemma-4-E4B-it-Q4_K_M.gguf`),
      makeRNFSFile('mtp-gemma-4-E4B-it-Q8_0.gguf', `${MODELS_DIR}/mtp-gemma-4-E4B-it-Q8_0.gguf`),
      makeRNFSFile('left-behind.gguf', `${MODELS_DIR}/left-behind.gguf`),
    ]);
    const model = (fileName: string) => ({
      id: fileName, name: fileName, author: 'x', fileName, filePath: `${MODELS_DIR}/${fileName}`,
      fileSize: 1, quantization: 'Q4', downloadedAt: '',
    });
    const result = await getOrphanedTextFiles(MODELS_DIR, async () => [
      model('qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf'),
      model('gemma-4-E4B-it-Q4_K_M.gguf'),
    ] as never);

    expect(result.map(file => file.name)).toEqual(['left-behind.gguf']);
  });

  it('correctly identifies mix of tracked and untracked files', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('model.gguf', `${MODELS_DIR}/model.gguf`, 4000),
      makeRNFSFile('mmproj.gguf', `${MODELS_DIR}/mmproj.gguf`, 500),
      makeRNFSFile('stray.gguf', `${MODELS_DIR}/stray.gguf`, 1000),
    ]);

    const result = await getOrphanedTextFiles(MODELS_DIR, makeModelWithMmProj);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('stray.gguf');
  });

  it('flags the folder of a cancelled MLX download that has weights and no settings yet', async () => {
    const folder = `${MODELS_DIR}/maker_Scout-MLX`;
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockImplementation(async (path: string) => (path === folder
      ? [makeRNFSFile('model-00002-of-00002.safetensors', `${folder}/model-00002-of-00002.safetensors`, 700)]
      : path === MODELS_DIR ? [makeRNFSDir('maker_Scout-MLX', folder), makeRNFSDir('image_models', `${MODELS_DIR}/image_models`)] : []));

    const result = await getOrphanedTextFiles(MODELS_DIR, () => Promise.resolve([]));

    expect(result.map(({ name, size }) => ({ name, size }))).toEqual([{ name: 'maker_Scout-MLX', size: 700 }]);
  });

  it('parses string file sizes', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSFile('orphan.gguf', `${MODELS_DIR}/orphan.gguf`, '8192'),
    ]);

    const result = await getOrphanedTextFiles(MODELS_DIR, () => Promise.resolve([]));

    expect(result[0].size).toBe(8192);
  });
});

// ============================================================================
// getOrphanedImageDirs
// ============================================================================

describe('getOrphanedImageDirs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('never calls the image model in use orphaned when its stored path names an old app container (hand test 8)', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSDir('sd-offgrid-ai--realvisxl-v5.0-lightning-GGUF-Q4', `${IMAGE_MODELS_DIR}/sd-offgrid-ai--realvisxl-v5.0-lightning-GGUF-Q4`),
      makeRNFSDir('left-behind', `${IMAGE_MODELS_DIR}/left-behind`),
    ]);
    const stale = '/var/mobile/Containers/Data/Application/OLD-UUID/Documents/image_models';
    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, async () => [
      makeImageModel({ id: 'realvis', modelPath: `${stale}/sd-offgrid-ai--realvisxl-v5.0-lightning-GGUF-Q4/model.gguf` }),
    ]);

    expect(result.map(dir => dir.name)).toEqual(['left-behind']);
  });

  it('returns empty array when image models directory does not exist', async () => {
    mockedRNFS.exists.mockResolvedValue(false);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    expect(result).toEqual([]);
    expect(RNFS.readDir).not.toHaveBeenCalled();
  });

  it('returns empty array when directory is empty', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    expect(result).toEqual([]);
  });

  it('flags directories not tracked by any model', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('unknown-model', `${IMAGE_MODELS_DIR}/unknown-model`),
      ])
      .mockResolvedValueOnce([
        makeRNFSFile('model.onnx', `${IMAGE_MODELS_DIR}/unknown-model/model.onnx`, 2000),
      ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('unknown-model');
    expect(result[0].size).toBe(2000);
  });

  it('does not flag directory whose path matches modelPath exactly', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSDir('sd-model', `${IMAGE_MODELS_DIR}/sd-model`),
    ]);
    const imageModelsGetter = () => Promise.resolve([
      makeImageModel({ modelPath: `${IMAGE_MODELS_DIR}/sd-model` }),
    ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, imageModelsGetter);

    expect(result).toHaveLength(0);
  });

  it('does not flag CoreML parent directory when modelPath is nested inside it', async () => {
    // CoreML models store compiled subdir as modelPath:
    //   modelPath = /image_models/coreml-model/model_compiled.mlmodelc
    // The parent dir /image_models/coreml-model also contains tokenizer files
    // and must NOT be reported as an orphan.
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir.mockResolvedValue([
      makeRNFSDir('coreml-model', `${IMAGE_MODELS_DIR}/coreml-model`),
    ]);
    const imageModelsGetter = () => Promise.resolve([
      makeImageModel({
        id: 'coreml-model',
        modelPath: `${IMAGE_MODELS_DIR}/coreml-model/model_compiled.mlmodelc`,
      }),
    ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, imageModelsGetter);

    expect(result).toHaveLength(0);
  });

  it('flags directory when no model has a path inside it', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('orphan-dir', `${IMAGE_MODELS_DIR}/orphan-dir`),
      ])
      .mockResolvedValueOnce([]);

    const imageModelsGetter = () => Promise.resolve([
      // Tracked model is in a completely different directory
      makeImageModel({ modelPath: `${IMAGE_MODELS_DIR}/other-model` }),
    ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, imageModelsGetter);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('orphan-dir');
  });

  it('handles readDir failure on orphaned subdirectory gracefully (size=0)', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('broken-dir', `${IMAGE_MODELS_DIR}/broken-dir`),
      ])
      .mockRejectedValueOnce(new Error('Permission denied'));

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('broken-dir');
    expect(result[0].size).toBe(0);
  });

  it('sums all file sizes in an orphaned directory', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('orphan-model', `${IMAGE_MODELS_DIR}/orphan-model`),
      ])
      .mockResolvedValueOnce([
        makeRNFSFile('unet.onnx', `${IMAGE_MODELS_DIR}/orphan-model/unet.onnx`, 1_000_000),
        makeRNFSFile('vae.onnx', `${IMAGE_MODELS_DIR}/orphan-model/vae.onnx`, 500_000),
        makeRNFSDir('subdir', `${IMAGE_MODELS_DIR}/orphan-model/subdir`),
      ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    // Only files are summed, not subdirectories
    expect(result[0].size).toBe(1_500_000);
  });

  it('parses string file sizes inside orphaned directories', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('orphan-model', `${IMAGE_MODELS_DIR}/orphan-model`),
      ])
      .mockResolvedValueOnce([
        makeRNFSFile('model.onnx', `${IMAGE_MODELS_DIR}/orphan-model/model.onnx`, '2048000'),
      ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, () => Promise.resolve([]));

    expect(result[0].size).toBe(2_048_000);
  });

  it('correctly separates tracked and orphaned directories', async () => {
    mockedRNFS.exists.mockResolvedValue(true);
    mockedRNFS.readDir
      .mockResolvedValueOnce([
        makeRNFSDir('tracked-model', `${IMAGE_MODELS_DIR}/tracked-model`),
        makeRNFSDir('orphan-model', `${IMAGE_MODELS_DIR}/orphan-model`),
      ])
      .mockResolvedValueOnce([
        makeRNFSFile('f.onnx', `${IMAGE_MODELS_DIR}/orphan-model/f.onnx`, 100),
      ]);

    const imageModelsGetter = () => Promise.resolve([
      makeImageModel({ modelPath: `${IMAGE_MODELS_DIR}/tracked-model` }),
    ]);

    const result = await getOrphanedImageDirs(IMAGE_MODELS_DIR, imageModelsGetter);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('orphan-model');
  });
});
