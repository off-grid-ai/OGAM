/**
 * What a picked, not yet loaded model can do. Which names and templates mean what is OGAI-E's (its abilities.test.mjs);
 * here: what the app adds from its own record of the model.
 */
import { predictGgufCapabilities, predictModelCapabilities } from '../../../src/services/ggufCapabilities';
import { createDownloadedModel } from '../../utils/factories';

describe('predictGgufCapabilities', () => {
  it('promises nothing without a model', () => {
    for (const none of [null, undefined]) expect(predictGgufCapabilities(none)).toEqual({ tools: false, thinking: false, vision: false });
  });

  it('knows a family by its repo, its title or its file name', () => {
    for (const model of [{ id: 'unsloth/gemma-4-E2B-it-GGUF' }, { name: 'Gemma 4 E2B' }, { fileName: 'gemma-4-E2B-it-Q4_K_M.gguf' }])
      expect(predictGgufCapabilities(model)).toMatchObject({ tools: true, thinking: true });
  });

  it('does not offer thinking when the model card says the model does not think', () => {
    expect(predictGgufCapabilities({ name: 'Gemma 4 E2B', reasoning: false })).toMatchObject({ tools: true, thinking: false });
  });

  it('sees photos when its projector is on the phone, whatever its name says', () => {
    expect(predictGgufCapabilities({ name: 'Test Model', mmProjPath: '/models/mmproj.gguf' }).vision).toBe(true);
    expect(predictGgufCapabilities({ name: 'Gemma 4 vision' }).vision).toBe(false);
  });

  it('a LiteRT build says itself whether it sees photos', () => {
    const model = createDownloadedModel({ engine: 'litert', fileName: 'gemma.litertlm', liteRTVision: true } as never);
    expect(predictModelCapabilities(model).vision).toBe(true);
  });
});
