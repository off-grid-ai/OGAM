/** Which of a model's files this phone's GPU and NPU speed up. OGAI-E says it for a .gguf; a LiteRT file is made for them. */
import { phoneChipsSpeedUp } from '@ogai/react-native';
import { ModelInfo, ModelFile } from '../types';
import { isLiteRTFileName } from './modelHelpers';

const isLiteRTFile = (file: ModelFile): boolean =>
  isLiteRTFileName(file.name) || file.quantization?.toLowerCase() === 'litert';

/** Whether a model has a file the GPU or NPU speeds up. One with only K-quants (Q4_K_M) would run at the processor's speed. */
export function modelSupportsNpuGpu(model: Pick<ModelInfo, 'files'>): boolean {
  return (model.files ?? []).some(file => isLiteRTFile(file) || phoneChipsSpeedUp(file.quantization));
}
