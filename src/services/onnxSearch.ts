import { NativeModules } from 'react-native';

/**
 * A search model on Qualcomm's Hexagon NPU, through ONNX Runtime (OnnxModule.kt). Android only. The file
 * is prepared for the NPU, so it runs nowhere else.
 */
interface OnnxNative {
  open(path: string, device: 'hexagon', threads: number): Promise<{ id: number; device: string }>;
  embed(id: number, tokens: number[]): Promise<number[]>;
  close(id: number): Promise<void>;
}

/** Which engine a search model's file is for, by its name: .onnx is the NPU's, everything else is llama.cpp's. */
export const isNpuSearchModel = (id: string | undefined): boolean => !!id?.endsWith('.onnx');

/** The longest text the prepared file takes, in tokens (OnnxModule NPU_LENGTH). */
const MAX_TOKENS = 256;
/** What a BERT encoder reads before and after every text. */
const START = 101;
const END = 102;

export interface NpuSearchModel {
  embed(tokens: number[]): Promise<number[]>;
  close(): Promise<void>;
}

/** Opens the model, or throws: also when its work did not run on the NPU. */
export async function openOnNpu(path: string): Promise<NpuSearchModel> {
  const onnx = NativeModules.OnnxModule as OnnxNative | undefined;
  if (!onnx) throw new Error('This phone cannot run this search model.');
  const { id, device } = await onnx.open(path, 'hexagon', 2);
  if (device !== 'hexagon') {
    await onnx.close(id);
    throw new Error(`This search model needs the phone's AI chip, but it ran on ${device}.`);
  }
  return {
    embed: tokens => onnx.embed(id, [START, ...tokens.slice(0, MAX_TOKENS - 2), END]),
    close: () => onnx.close(id),
  };
}
