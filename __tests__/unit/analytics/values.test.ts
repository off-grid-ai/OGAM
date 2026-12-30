/**
 * The spec's value rules (docs/ANALYTICS.md, "Shared value rules"): pure functions, checked as
 * input → output tables.
 */
import {
  batteryPct,
  bytesToGb,
  computeBackend,
  contextBucket,
  countBucket,
  errorCode,
  fileExtension,
  ignore,
  languageOnly,
  modelRef,
  ms,
  msSince,
  oneDecimal,
  releaseChannel,
  screenName,
  settingChangeKey,
  sizeBucket,
  toolFeature,
} from '../../../src/services/analytics/values';

const GB = 1024 * 1024 * 1024;

describe('analytics value rules', () => {
  it.each([
    ['owner/repo/file.gguf', undefined, 'owner/repo'],
    ['anything', 'unsloth/Qwen3-GGUF', 'unsloth/Qwen3-GGUF'],
    ['m', 'unsloth/Qwen3-GGUF/sub/path', 'unsloth/Qwen3-GGUF'],
    ['local_import/my secret notes.gguf', undefined, 'custom'],
    ['local_my_zip_123', undefined, 'custom'],
    ['recovered_family.gguf', undefined, 'custom'],
    ['anythingv5_cpu', undefined, 'anythingv5_cpu'],
    ['image:anythingv5_cpu', undefined, 'anythingv5_cpu'],
    ['image:local_my_zip_123', undefined, 'custom'],
    ['sd-someone--Some-XL--my.file_v2.safetensors', undefined, 'someone/Some-XL'],
    ['has spaces in it', undefined, 'custom'],
    [null, undefined, 'custom'],
    [undefined, 'not a repo', 'custom'],
  ])('model %p (origin %p) is sent as %p', (id, repo, expected) => {
    expect(modelRef(id as string | null | undefined, repo)).toBe(expected);
  });

  it.each([
    [undefined, undefined],
    [0, undefined],
    [0.5 * GB, '<1GB'],
    [1.5 * GB, '1-2GB'],
    [3 * GB, '2-4GB'],
    [6 * GB, '4-8GB'],
    [9 * GB, '>8GB'],
  ])('size %p is bucketed as %p', (bytes, bucket) => {
    expect(sizeBucket(bytes)).toBe(bucket);
  });

  it.each([
    [undefined, undefined],
    [0, undefined],
    [1000, '<2k'],
    [4000, '2-8k'],
    [16000, '8-32k'],
    [64000, '>32k'],
  ])('context of %p tokens is bucketed as %p', (tokens, bucket) => {
    expect(contextBucket(tokens)).toBe(bucket);
  });

  it('rounds durations, rates, sizes and battery as the spec says', () => {
    expect(ms(12.6)).toBe(13);
    expect(ms(undefined)).toBeUndefined();
    expect(ms(Number.NaN)).toBeUndefined();
    expect(oneDecimal(12.34)).toBe(12.3);
    expect(oneDecimal(null)).toBeUndefined();
    expect(bytesToGb(1.26 * GB)).toBe(1.3);
    expect(bytesToGb(undefined)).toBeUndefined();
    expect(batteryPct(0.64)).toBe(60);
    expect(batteryPct(-1)).toBeUndefined();
    expect(batteryPct(undefined)).toBeUndefined();
  });

  it('error codes come from our error classes, never a message', () => {
    expect(errorCode(Object.assign(new Error('Not enough space for /Users/me/x'), { code: 'disk_full' }))).toBe('disk_full');
    class OverridableMemoryError extends Error {
      name = 'OverridableMemoryError';
    }
    expect(errorCode(new OverridableMemoryError('my private prompt'))).toBe('OverridableMemoryError');
    expect(errorCode(new Error('my private prompt'))).toBe('error');
    expect(errorCode({ code: 'has spaces: and text' })).toBe('error');
    expect(errorCode('a raw message')).toBe('error');
    expect(errorCode(undefined)).toBe('error');
  });

  it('a plain Error says what it was about with a code from the fixed list, never its words', () => {
    const cases: Array<[string, string]> = [
      ['Not enough free memory to load this model, even after freeing other models. Close other apps.', 'memory_refused_after_override'],
      ['Model not found', 'model_not_found'],
      ['Model file not found at: /data/user/0/ai.offgridmobile/files/models/x.gguf', 'file_missing'],
      ['Projector file metadata is unavailable', 'projector_failed'],
      ['Cannot load model: the file is truncated', 'model_file_damaged'],
      ['Cannot load model: Model file too small (0 bytes) — likely corrupted or incomplete download', 'model_file_damaged'],
      ['Cannot load model: Invalid model file — not a GGUF file (header: <htm)', 'model_file_damaged'],
      ["llama_model_load: error loading model: unknown model architecture: 'x'", 'model_unsupported'],
      ['Cannot load model: This file only speeds up another model. It cannot run on its own.', 'not_a_chat_model'],
      ['Cannot load model: This file is an add-on for another model. It cannot run on its own.', 'not_a_chat_model'],
      ['Cannot load model: Failed to validate model file: permission denied', 'invalid_model'],
      ['Context is full', 'context_full'],
      ['Failed to evaluate chunks', 'engine_run_failed'],
      ['Context is busy', 'engine_busy'],
      ['Generation already in progress', 'engine_busy'],
      ['No model loaded', 'no_model_loaded'],
      ['Unsupported image URI: content://private/photo', 'unsupported'],
      ['Failed to load model', 'native_load_failed'],
      ['Failed to initialize context', 'native_load_failed'],
      ['The image model is still in use and could not be unloaded.', 'unload_stuck'],
      ['Model load timed out after 120s', 'timeout'],
      ['ENOSPC: no space left on device, write', 'disk_full'],
      ['Network request failed', 'network'],
      ['std::bad_alloc', 'out_of_memory'],
      ['Download cancelled', 'cancelled'],
    ];
    for (const [message, code] of cases) expect(errorCode(new Error(message))).toBe(code);
    // Nothing from the message itself ever leaves: unknown text is still the bare code.
    expect(errorCode(new Error('Failed to load my diary entry about Alice'))).toBe('native_load_failed');
    expect(errorCode(new Error('my private prompt'))).toBe('error');
    // A code or class name still wins over the message.
    expect(errorCode(Object.assign(new Error('Failed to load model'), { code: 'ERR_INVALID_MODEL' }))).toBe('ERR_INVALID_MODEL');
  });

  it('keeps the language only, the channel, the extension and the feature', () => {
    expect(languageOnly('en-GB')).toBe('en');
    expect(languageOnly('pt_BR')).toBe('pt');
    expect(languageOnly(undefined)).toBe('unknown');
    expect(releaseChannel('0.0.117')).toBe('stable');
    expect(releaseChannel('0.0.117-beta.1')).toBe('nightly');
    expect(fileExtension('Quarterly Plan.PDF')).toBe('pdf');
    expect(fileExtension('no-extension')).toBeUndefined();
    expect(fileExtension(undefined)).toBeUndefined();
    expect(toolFeature('web_search')).toBe('web_search');
    expect(toolFeature('read_url')).toBe('web_search');
    expect(toolFeature('clipboard_read')).toBe('clipboard');
    expect(toolFeature('browser_open')).toBe('browser_action');
    expect(toolFeature('calculator')).toBe('tools');
  });

  it.each([
    ['htp', 'npu'], ['npu', 'npu'], ['qnn', 'npu'],
    ['metal', 'gpu'], ['opencl', 'gpu'], ['gpu', 'gpu'], ['coreml', 'gpu'],
    ['cpu', 'cpu'], ['mnn', 'cpu'], [undefined, 'cpu'],
  ])('backend setting %p is %p', (setting, backend) => {
    expect(computeBackend(setting)).toBe(backend);
  });

  it('a dropped failure resolves to nothing', () => {
    expect(ignore()).toBeUndefined();
  });
});

describe('screen names, setting keys and usage counts', () => {
  it.each([
    ['HomeTab', 'home'],
    ['ModelsTab', 'models'],
    ['ProjectDetail', 'project-detail'],
    ['AutoSetup', 'auto-setup'],
    ['text', 'text'],
    ['model-selector', 'model-selector'],
    ['', null],
    [undefined, null],
  ])('screen %s → %s', (name, screen) => {
    expect(screenName(name)).toBe(screen);
  });

  it.each([
    ['theme', 'dark', 'theme=dark'],
    ['flashAttn', true, 'flash_attn=true'],
    ['cacheType', 'q8_0', 'cache_type=q8_0'],
    ['temperature', 0.7, 'temperature'],
    ['systemPrompt', 'You are my lawyer', 'system_prompt'],
    ['classifierModelId', 'my-secret-model', 'classifier_model_id'],
    ['analyticsUsage', true, null],
    ['analyticsLastPromptAt', 123, null],
  ])('setting %s = %p counts as %p', (key, value, expected) => {
    expect(settingChangeKey(key, value)).toBe(expected);
  });

  it('rounds counts down to a fixed step', () => {
    expect([undefined, -3, 0, 1, 2, 4, 5, 9, 24, 26, 99, 101, 499, 999, 5000].map(countBucket)).toEqual([
      0, 0, 0, 1, 2, 2, 5, 5, 10, 25, 50, 100, 250, 500, 1000,
    ]);
  });
});

describe('time since a moment the OS reports', () => {
  it.each([
    [1_000, 5_000, 4_000],
    [undefined, 5_000, undefined],
    [null, 5_000, undefined],
    [0, 5_000, undefined],
    [-1, 5_000, undefined],
    [9_000, 5_000, undefined],
  ])('from %p to %p is %p', (start, now, expected) => {
    expect(msSince(start as number | null | undefined, now)).toBe(expected);
  });
});
