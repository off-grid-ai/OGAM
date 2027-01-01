import RNFS from 'react-native-fs';
import { validateModelFile } from '../../../src/services/llmSafetyChecks';
import { defaultNativeFileSystemBoundary } from '../../harness/nativeFileSystem';

jest.mock('react-native-fs', () => {
  const { defaultNativeFileSystemBoundary: boundary } = require('../../harness/nativeFileSystem');
  return { __esModule: true, default: boundary.module, ...boundary.module };
});

const mockedRNFS = RNFS as jest.Mocked<typeof RNFS>;

describe('validateModelFile', () => {
  beforeEach(() => {
    defaultNativeFileSystemBoundary.reset();
  });

  it('returns invalid when file is too small', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/tiny.gguf', 100);

    const result = await validateModelFile('/models/tiny.gguf');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('too small');
    expect(result.code).toBe('model_file_damaged');
  });

  it.each([
    '/models/Qwen3.5-9B-MTP-ONLY-Q4_K_M.gguf',
    '/models/MTP/mtp-gemma-4-E4B-it-Q8_0.gguf',
    '/models/mtp-Qwen3.8-27B-Q4_0.gguf',
    '/models/Qwen3.5-9B-DFlash-Q4_0.gguf',
  ])('refuses %s, which only speeds up another model, before the engine loads it', async path => {
    defaultNativeFileSystemBoundary.seedFile(path, 1_000_000);

    const result = await validateModelFile(path);
    expect(result).toEqual({
      valid: false,
      reason: 'This file only speeds up another model. It cannot run on its own.',
      code: 'not_a_chat_model',
    });
  });

  it('refuses a LoRA adapter before the engine loads it, and not a merged model named after one', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/Inkling-2-Mini-Uncensored-LoRA.gguf', 40_000_000);
    expect(await validateModelFile('/models/Inkling-2-Mini-Uncensored-LoRA.gguf')).toEqual({
      valid: false,
      reason: 'This file is an add-on for another model. It cannot run on its own.',
      code: 'not_a_chat_model',
    });
    defaultNativeFileSystemBoundary.seedFile('/models/my-model-lora.Q4_K_M.gguf', 1_000_000);
    expect((await validateModelFile('/models/my-model-lora.Q4_K_M.gguf')).reason ?? '').not.toContain('add-on');
  });

  it('refuses an importance matrix, which is calibration data and not a model', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/Spark-X2.6-4B-imatrix.gguf', 7_151_872);

    const result = await validateModelFile('/models/Spark-X2.6-4B-imatrix.gguf');
    expect(result).toEqual({
      valid: false,
      reason: 'This file is calibration data for making a model, not a model. Choose one of the sizes instead.',
      code: 'not_a_chat_model',
    });
  });

  it('refuses a split model with a part missing, and loads it once every part is beside the first', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/M-Q8_0-00001-of-00003.gguf', 1_000_000);
    defaultNativeFileSystemBoundary.seedFile('/models/M-Q8_0-00003-of-00003.gguf', 1_000_000);
    expect(await validateModelFile('/models/M-Q8_0-00001-of-00003.gguf')).toEqual({
      valid: false,
      reason: 'This model comes in 3 parts and M-Q8_0-00002-of-00003.gguf is missing. Download it again to fetch the missing part.',
      missingPart: true,
    });

    defaultNativeFileSystemBoundary.seedFile('/models/M-Q8_0-00002-of-00003.gguf', 1_000_000);
    expect(await validateModelFile('/models/M-Q8_0-00001-of-00003.gguf')).toEqual({ valid: true });
  });

  it('does not call a part missing when the folder could not be read', async () => {
    for (const n of [1, 2]) defaultNativeFileSystemBoundary.seedFile(`/models/M-Q8_0-0000${n}-of-00002.gguf`, 1_000_000);
    const readDir = mockedRNFS.readDir.getMockImplementation()!;
    let reads = 0;
    mockedRNFS.readDir.mockImplementation(async path => {
      reads += 1;
      if (reads === 2) throw new Error('EIO');
      return readDir(path);
    });
    try {
      expect(await validateModelFile('/models/M-Q8_0-00001-of-00002.gguf')).toEqual({ valid: true });
      expect(reads).toBeGreaterThan(1);
    } finally {
      mockedRNFS.readDir.mockImplementation(readDir);
    }
  });

  it('returns valid for a proper GGUF file', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/test.gguf', 1_000_000);

    const result = await validateModelFile('/models/test.gguf');
    expect(result).toEqual({ valid: true });
  });

  it('returns invalid when header is not GGUF', async () => {
    defaultNativeFileSystemBoundary.seedTextFile(
      '/models/test.bin',
      'NOPE',
      1_000_000,
    );

    const result = await validateModelFile('/models/test.bin');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('not a GGUF file');
    expect(result.code).toBe('model_file_damaged');
  });

  it('returns valid when RNFS.read() throws (iOS bridging workaround)', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/test.gguf', 1_000_000);
    mockedRNFS.read.mockRejectedValueOnce(new Error('NSInteger bridge error'));

    const result = await validateModelFile('/models/test.gguf');
    expect(result).toEqual({ valid: true });
  });

  it('returns invalid when the safe directory lookup cannot find the file', async () => {
    const result = await validateModelFile('/models/missing.gguf');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('not found');
    expect(result.code).toBe('model_missing');
  });

  it('handles string file size from stat', async () => {
    defaultNativeFileSystemBoundary.seedFile('/models/test.gguf', 5_000_000);
    defaultNativeFileSystemBoundary.setReportedFileSize(
      '/models/test.gguf',
      '5000000',
    );

    const result = await validateModelFile('/models/test.gguf');
    expect(result).toEqual({ valid: true });
  });
});
