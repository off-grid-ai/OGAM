import {
  coreMLEncoderPath,
  coreMLEncoderUrl,
  IOS_ANE_ROUTE_MODELS,
  pickWhisperRoute,
  whisperModelIdFromPath,
} from '../../../src/services/whisperCoreML';

describe('whisperCoreML', () => {
  it('puts the Core ML encoder next to the model, as whisper.cpp expects', () => {
    expect(coreMLEncoderPath('/docs/whisper/ggml-base.en.bin')).toBe('/docs/whisper/ggml-base.en-encoder.mlmodelc');
    expect(coreMLEncoderPath('/docs/whisper/model.gguf')).toBeNull();
  });

  it('points at the published encoder zip for a catalog model', () => {
    expect(coreMLEncoderUrl('small')).toBe(
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-encoder.mlmodelc.zip',
    );
  });

  it('reads the catalog id from a ggml file name', () => {
    expect(whisperModelIdFromPath('/a/b/ggml-large-v3-turbo.bin')).toBe('large-v3-turbo');
    expect(whisperModelIdFromPath('/a/b/ggml-tiny.en.bin')).toBe('tiny.en');
    expect(whisperModelIdFromPath('/a/b/other.bin')).toBeNull();
  });

  it('starts with no model on the Neural Engine route until an iPhone measurement adds it', () => {
    expect(IOS_ANE_ROUTE_MODELS.size).toBe(0);
  });

  it('keeps whisper.rn defaults off iOS', () => {
    const r = pickWhisperRoute({ platform: 'android', modelId: 'base.en', encoderPresent: true, aneModels: new Set(['base.en']) });
    expect(r.route).toBe('default');
    expect(r.options).toEqual({});
  });

  it('stays on Metal for a model not measured faster on the Neural Engine', () => {
    const r = pickWhisperRoute({ platform: 'ios', modelId: 'tiny', encoderPresent: true, aneModels: new Set(['base.en']) });
    expect(r.route).toBe('metal');
    expect(r.options).toEqual({});
    expect(r.reason).toMatch(/not measured faster/);
  });

  it('stays on Metal, and says why, when the encoder is missing', () => {
    const r = pickWhisperRoute({ platform: 'ios', modelId: 'base.en', encoderPresent: false, aneModels: new Set(['base.en']) });
    expect(r.route).toBe('metal');
    expect(r.reason).toMatch(/not downloaded/);
  });

  it('runs a listed model with its encoder on the Neural Engine, GPU off so whisper.rn keeps Core ML', () => {
    const r = pickWhisperRoute({ platform: 'ios', modelId: 'base.en', encoderPresent: true, aneModels: new Set(['base.en']) });
    expect(r.route).toBe('ane');
    expect(r.options).toEqual({ useGpu: false, useCoreMLIos: true });
    expect(r.reason).toMatch(/Neural Engine/);
  });
});
