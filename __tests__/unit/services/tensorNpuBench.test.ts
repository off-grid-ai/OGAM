/**
 * Fastest settings for a Tensor NPU build: the NPU leg runs the build, the CPU leg runs the same base
 * model from another downloaded file, and the line in the settings card names both speeds.
 */
import { cpuTwinOf, tensorVerdictLine, type TensorNpuVerdict } from '../../../src/services/tensorNpuBench';
import { createDownloadedModel } from '../../utils/factories';

const g4 = createDownloadedModel({ id: 'g4', engine: 'litert', fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G4.litertlm' });
const g5e2b = createDownloadedModel({ id: 'e2b-g5', engine: 'litert', fileName: 'gemma-4-E2B-it_Google_Tensor_G5.litertlm' });
const gguf1b = createDownloadedModel({ id: 'gguf-1b', fileName: 'gemma-3-1b-it-Q4_0.gguf' });
const gguf12b = createDownloadedModel({ id: 'gguf-12b', fileName: 'gemma-3-12b-it-Q4_K_M.gguf' });
const e2bPortable = createDownloadedModel({ id: 'e2b', engine: 'litert', fileName: 'gemma-4-E2B-it.litertlm' });

describe('the CPU twin of a Tensor build', () => {
  it('is a GGUF of the same base model, never a bigger sibling', () => {
    expect(cpuTwinOf(g4, [g4, gguf12b, gguf1b])?.id).toBe('gguf-1b');
  });

  it('is a portable LiteRT build when no GGUF of that model is downloaded', () => {
    expect(cpuTwinOf(g5e2b, [g5e2b, e2bPortable, gguf1b])?.id).toBe('e2b');
  });

  it('is never another Tensor build', () => {
    expect(cpuTwinOf(g4, [g4, createDownloadedModel({ id: 'g5', engine: 'litert', fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm' })])).toBeNull();
  });

  it('is missing when the person has only the Tensor build', () => {
    expect(cpuTwinOf(g4, [g4])).toBeNull();
  });
});

const verdict = (over: Partial<TensorNpuVerdict>): TensorNpuVerdict => ({ results: [], fastest: 'cpu', wrong: [], cpuTwin: null, ...over });
const leg = (backend: 'npu' | 'cpu', tokensPerSecond: number | null) => ({ backend, tokensPerSecond, ranOn: tokensPerSecond === null ? null : backend, fileName: 'f' });

describe('the verdict line', () => {
  it('names both speeds', () => {
    expect(tensorVerdictLine(verdict({ results: [leg('cpu', 11.24), leg('npu', 25.66)], fastest: 'npu' }))).toBe('NPU 25.7 tok/s · CPU 11.2 tok/s');
  });

  it('says when the NPU did not run', () => {
    expect(tensorVerdictLine(verdict({ results: [leg('cpu', 11.2), leg('npu', null)] }))).toBe('NPU did not run · CPU 11.2 tok/s');
  });

  it('says when the NPU answered wrong', () => {
    expect(tensorVerdictLine(verdict({ results: [leg('cpu', 11.2), leg('npu', 30)], wrong: ['npu'] }))).toBe('NPU 30.0 tok/s, wrong answer · CPU 11.2 tok/s');
  });

  it('says how to get a CPU number when there is no CPU file of this model', () => {
    expect(tensorVerdictLine(verdict({ results: [leg('npu', 25)], fastest: 'npu' }))).toBe('NPU 25.0 tok/s · CPU not measured: download this model as GGUF to compare');
  });
});
