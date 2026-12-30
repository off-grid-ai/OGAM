/**
 * Which engine a search model's file is for, by its name: .onnx is prepared for a Snapdragon's AI chip, everything
 * else is a GGUF.
 */
export const isNpuSearchModel = (id: string | undefined): boolean => !!id?.endsWith('.onnx');
