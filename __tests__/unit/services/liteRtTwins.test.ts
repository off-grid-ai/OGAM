/** Of the models a person has, the same one in another file: what the speed test compares, with nothing downloaded for it. */
import { liteRtBaseKey, liteRtCpuTwin, liteRtGpuTwin } from '../../../src/services/liteRtTwins';

const G3 = { fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G3.litertlm', engine: 'litert' };
const G5 = { fileName: 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm', engine: 'litert' };

it('the CPU twin is the same base model in a file the CPU can run, a GGUF first, never another NPU build', () => {
  const gguf = { fileName: 'gemma-3-1b-it-Q4_0.gguf', engine: 'llama' };
  const bigger = { fileName: 'gemma-3-12b-it-Q4_0.gguf', engine: 'llama' };
  const portable = { fileName: 'Gemma3-1B-IT_multi-prefill-seq_q4_ekv1280.litertlm', engine: 'litert' };
  const key = liteRtBaseKey('Gemma 3 1B (Tensor NPU)');
  expect(liteRtCpuTwin(key, G5, [G5, G3, bigger, portable, gguf])).toBe(gguf);
  expect(liteRtCpuTwin(key, G5, [G5, G3, portable])).toBe(portable);
  expect(liteRtCpuTwin(key, G5, [G5, G3, bigger])).toBeNull();
  expect(liteRtCpuTwin('', G5, [G5, gguf])).toBeNull();
});

it('the GPU twin of a GGUF is a portable LiteRT build of the same base model, never an NPU build', () => {
  type File = { fileName: string; engine: string; name?: string };
  const gguf: File = { fileName: 'gemma-4-E2B-it-Q4_K_M.gguf', engine: 'llama' };
  const portable: File = { fileName: 'gemma-4-E2B-it.litertlm', engine: 'litert', name: 'Gemma 4 E2B' };
  const npu: File = { fileName: 'gemma-4-E2B-it_Google_Tensor_G5.litertlm', engine: 'litert', name: 'Gemma 4 E2B (Tensor NPU)' };
  const other: File = { fileName: 'gemma-4-E4B-it.litertlm', engine: 'litert', name: 'Gemma 4 E4B' };
  const unnamed: File = { fileName: 'my-model.litertlm', engine: 'litert' };
  const keyOf = (file: File) => (file.name ? liteRtBaseKey(file.name) : '');
  expect(liteRtGpuTwin(gguf, [gguf, npu, other, unnamed, portable], keyOf)).toBe(portable);
  expect(liteRtGpuTwin(gguf, [gguf, npu, other, unnamed], keyOf)).toBeNull();
  expect(liteRtGpuTwin(portable, [gguf, portable], keyOf)).toBeNull();
});
