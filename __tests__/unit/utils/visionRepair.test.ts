import { needsVisionRepair } from '../../../src/services/visionRepair';

describe('visionRepair', () => {
  describe('needsVisionRepair', () => {
    it('returns false when model is null', () => {
      expect(needsVisionRepair(null)).toBe(false);
    });

    it('returns false when mmProjPath exists', () => {
      expect(needsVisionRepair({ mmProjPath: '/path/to/proj' })).toBe(false);
    });

    it('returns true when vision metadata exists but no path', () => {
      expect(needsVisionRepair({ mmProjFileName: 'proj.gguf' })).toBe(true);
    });

    it('returns true when catalog file advertises an mmproj', () => {
      expect(needsVisionRepair(
        { name: 'Anything' },
        {
          name: 'file.gguf',
          size: 100,
          quantization: 'Q4',
          downloadUrl: '',
          mmProjFile: { name: 'proj.gguf', size: 50, downloadUrl: '' },
        },
      )).toBe(true);
    });

    it('returns true when persisted vision flag exists without path', () => {
      expect(needsVisionRepair({ isVisionModel: true })).toBe(true);
    });

    it('falls back to name-based vision detection when metadata is missing', () => {
      expect(needsVisionRepair({ name: 'Llama-Vision-Model', fileName: 'llm.gguf' })).toBe(true);
    });

    it('returns false for a plain text model with no vision metadata or vision-like name', () => {
      // Exercises the looksLikeVisionByName=false path → final return false
      expect(needsVisionRepair({ name: 'SmolLM2 360M', fileName: 'SmolLM2-360M-Q8_0.gguf' })).toBe(false);
    });

    it('returns false when catalog is provided and explicitly has no mmproj', () => {
      // looksLikeVisionByName is true (name contains "vision") but catalog says no mmproj
      expect(needsVisionRepair(
        { name: 'MyVisionModel', fileName: 'model.gguf' },
        { name: 'model.gguf', size: 100, quantization: 'Q4', downloadUrl: '' },
      )).toBe(false);
    });

    it.each([
      ['MiniCPM-V-4.6-Thinking', true], // OGAM #366
      ['Qwen2.5VL 3B', true],
      ['Qwen3-Gemini-Distill', false], // a text model named after the cloud model it learned from
    ])('%s: %s', (name, repair) => {
      expect(needsVisionRepair({ name, fileName: 'model.gguf' })).toBe(repair);
    });

    it('never asks a LiteRT model for a vision file: it carries its own', () => {
      expect(needsVisionRepair({ name: 'Gemma Vision', fileName: 'gemma.litertlm', isVisionModel: true, engine: 'litert' })).toBe(false);
    });

    it('detects vision model by fileName containing "vl" when name is generic', () => {
      // Exercises the file.includes('vl') branch in looksLikeVisionByName
      expect(needsVisionRepair({ name: 'Generic Model', fileName: 'qwen2.5-vl-3b-Q4.gguf' })).toBe(true);
    });
  });
});

it('Downloads offers no projector repair for a LiteRT model that sees pictures itself', () => {
  const { modelStoreCompletedItems } = require('../../../src/screens/DownloadManagerScreen/downloadItemMapping');
  const [item] = modelStoreCompletedItems([{
    engine: 'litert', id: 'gemma', name: 'Gemma 4 E4B', author: 'google', fileName: 'gemma-4-E4B-it.litertlm', filePath: '/m/gemma.litertlm',
    fileSize: 3.4e9, quantization: 'int4', downloadedAt: '2026-12-30', liteRTVision: true,
  }], []);
  expect(item.isVisionModel).toBe(true);
  expect(needsVisionRepair(item)).toBe(false);
});
