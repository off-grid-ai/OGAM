/**
 * Fastest settings for a Tensor NPU build: the NPU leg runs the build, the CPU leg runs the same base
 * model from another downloaded file, and the line in the settings card names both speeds.
 */
import { cpuTwinOf, tensorVerdictLine, type TensorNpuVerdict } from '../../../src/services/tensorNpuBench';
import { createDownloadedModel } from '../../utils/factories';

const g5 = createDownloadedModel({ id: 'g5', engine: 'litert', fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm' });
const gguf1b = createDownloadedModel({ id: 'gguf-1b', fileName: 'gemma-3-1b-it-Q4_0.gguf' });
const gguf12b = createDownloadedModel({ id: 'gguf-12b', fileName: 'gemma-3-12b-it-Q4_K_M.gguf' });
const portable1b = createDownloadedModel({ id: 'portable-1b', engine: 'litert', fileName: 'Gemma3-1B-IT_multi-prefill-seq_q4_ekv1280.litertlm' });

describe('the CPU twin of a Tensor build', () => {
  it('is a GGUF of the same base model, never a bigger sibling', () => {
    expect(cpuTwinOf(g5, [g5, gguf12b, gguf1b])?.id).toBe('gguf-1b');
  });

  it('is a portable LiteRT build when no GGUF of that model is downloaded', () => {
    expect(cpuTwinOf(g5, [g5, portable1b, gguf12b])?.id).toBe('portable-1b');
  });

  it('is never another Tensor build', () => {
    expect(cpuTwinOf(g5, [g5, createDownloadedModel({ id: 'g4', engine: 'litert', fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G4.litertlm' })])).toBeNull();
  });

  it('is missing when the person has only the Tensor build', () => {
    expect(cpuTwinOf(g5, [g5])).toBeNull();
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

  it('gives each chip its first word on the long read', () => {
    const npu = { ...leg('npu', 25.66), firstWordSeconds: 0.42 };
    const cpu = { ...leg('cpu', 11.24), firstWordSeconds: 2.06 };
    expect(tensorVerdictLine(verdict({ results: [cpu, npu], fastest: 'npu' }))).toBe('NPU 25.7 tok/s, first word 0.4 s · CPU 11.2 tok/s, first word 2.1 s');
  });

  it('says plainly that the model runs only on the NPU when the same model finishes sooner on the CPU', () => {
    const npu = { ...leg('npu', 11.1), firstWordSeconds: 0.9 };
    const cpu = { ...leg('cpu', 38), firstWordSeconds: 2.1 };
    expect(tensorVerdictLine(verdict({ results: [cpu, npu], fastest: 'cpu' }), 'Gemma 3 1B'))
      .toBe('This model runs only on the NPU (11.1 tok/s, first word 0.9 s). On the CPU, Gemma 3 1B finishes its answer sooner (38.0 tok/s, first word 2.1 s).');
  });

  it('says how to get a CPU number when there is no CPU file of this model', () => {
    expect(tensorVerdictLine(verdict({ results: [leg('npu', 25)], fastest: 'npu' }))).toBe('NPU 25.0 tok/s · CPU not measured: download this model as GGUF to compare');
  });
});
