/**
 * npuSearch — ONNX Runtime on the Hexagon NPU at the device line (OGAI-E's OnnxModule.kt), for the search model.
 * Its vectors are the ones the llama.rn fake gives for the same text, turned by `drift`, as the real
 * whole-number copy is close to the full model but not equal. Call after installNativeBoundary and
 * installDocumentEngine (both replace initLlama), before requiring any src module.
 */
import type { NativeBoundary } from './nativeBoundary';

const DIMENSIONS = 384;

export function installNpuSearch(boundary: NativeBoundary) {
  const state = { device: 'hexagon', openError: '', runError: '', wrong: false, open: 0, runs: 0 };
  const { NativeModules } = require('react-native');
  NativeModules.OgaiOnnx = {
    open: jest.fn(async (path: string) => {
      if (state.openError) throw new Error(state.openError);
      if (!path.endsWith('.onnx') || !(await boundary.fs!.module.exists(path))) throw new Error(`No model at ${path}`);
      state.open++;
      return { id: state.open, device: state.device };
    }),
    embed: jest.fn(async (_id: number, tokens: number[]) => {
      if (state.runError) throw new Error(state.runError);
      if (tokens[0] !== 101 || tokens.at(-1) !== 102 || tokens.length > 256) throw new Error('Not a BERT sentence.');
      state.runs++;
      return Array.from({ length: DIMENSIONS }, (_v, i) => Math.sin(i + (tokens.length - 2) * 0.1 + (state.wrong ? 2 : 0.05)));
    }),
    close: jest.fn(async () => { state.open--; }),
  };
  const initLlama = boundary.llama!.module.initLlama as jest.Mock;
  const load = initLlama.getMockImplementation()!;
  initLlama.mockImplementation(async (params: unknown) => ({
    ...(await load(params)),
    tokenize: async (text: string) => ({ tokens: Array.from(text, () => 7) }), // one token a letter
  }));
  return state;
}
