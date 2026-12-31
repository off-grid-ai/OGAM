/**
 * The spec's model facts (`model`, `quant`, `engine`, `backend`) for the models this app runs.
 * Remote models are always `custom`: their names come from the person's own server.
 */
import { Platform } from 'react-native';
import { useAppStore, type AppSettings } from '../../stores/appStore';
import { isLiteRTModel, type DownloadedModel, type ONNXImageModel } from '../../types';
import type { ModelFacts } from './analytics';
import { computeBackend, modelRef } from './values';

export const REMOTE_MODEL_FACTS: ModelFacts = { model: 'custom', engine: 'remote', backend: 'remote' };

export function downloadedModelFacts(model: DownloadedModel, settings: AppSettings): ModelFacts {
  const litert = isLiteRTModel(model);
  return {
    model: modelRef(model.id, model.origin?.repoId),
    quant: model.quantization || undefined,
    engine: litert ? model.engine : 'llama.cpp',
    backend: computeBackend(model.engine === 'mlx' ? 'gpu' : litert ? settings.liteRTBackend : settings.inferenceBackend),
  };
}

/** The selected text model, or the remote route when one is in use. */
export function textModelFacts(remote: boolean): ModelFacts {
  if (remote) return REMOTE_MODEL_FACTS;
  const { downloadedModels, activeModelId, settings } = useAppStore.getState();
  const model = downloadedModels.find(m => m.id === activeModelId);
  return model
    ? downloadedModelFacts(model, settings)
    : { model: 'custom', engine: 'llama.cpp', backend: computeBackend(settings.inferenceBackend) };
}

/** A local video pack runs on stable-diffusion.cpp; the backend is known when it ends. */
export function videoModelFacts(modelId: string | undefined): ModelFacts {
  return { model: modelRef(modelId), engine: 'sd.cpp', backend: 'gpu' };
}

export function imageModelFacts(model: ONNXImageModel | undefined): ModelFacts {
  const backend = model?.backend;
  // SD packs run on stable-diffusion.cpp, on the GPU (Metal, Vulkan).
  if (backend === 'sd') return { model: modelRef(model?.id), engine: 'sd.cpp', backend: 'gpu' };
  return {
    model: modelRef(model?.id),
    engine: backend === 'coreml' || (!backend && Platform.OS === 'ios') ? 'coreml' : 'onnx',
    backend: computeBackend(backend),
  };
}
