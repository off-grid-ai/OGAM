import { useState, useCallback, useEffect } from 'react';
import { Alert } from 'react-native';
import { useAppStore } from '../stores';
import { setImageParameterOverride } from '@offgrid/models';
import { hasOwnImageParameters, mobileImageParameterDefaults, mobileImageSizeLimit, resolveMobileImageParameters } from '../services/imageParameterPolicy';
import { DEFAULT_IMAGE_STEPS } from '../utils/imageGenAdvice';
import { localDreamGeneratorService } from '../services/localDreamGenerator';
import { loadPhoneFacts, phoneFacts } from '../services/ogaiEngine';

/** The picture GPU switch: offered only on a phone whose GPU can draw. Elsewhere it would change nothing. */
export function useImageGpu() {
  const { settings, updateSettings } = useAppStore();
  const [offered, setOffered] = useState(phoneFacts()?.opencl === true);
  useEffect(() => {
    loadPhoneFacts().then(facts => setOffered(facts.opencl), () => undefined);
  }, []);
  return { offered, on: settings?.imageUseOpenCL ?? true, setOn: (value: boolean) => updateSettings({ imageUseOpenCL: value }) };
}

export function useClearGpuCache() {
  const { downloadedImageModels, activeImageModelId } = useAppStore();
  const [clearing, setClearing] = useState(false);

  const handleClearCache = useCallback(async () => {
    const activeModel = downloadedImageModels.find(m => m.id === activeImageModelId);
    if (!activeModel?.modelPath) {
      Alert.alert('No Model', 'Load an image model first.');
      return;
    }
    setClearing(true);
    try {
      const cleared = await localDreamGeneratorService.clearOpenCLCache(activeModel.modelPath);
      Alert.alert('Cache Cleared', `Removed ${cleared} GPU cache file(s). Next generation will retune GPU kernels (first run may be slower).`);
    } catch (e: any) {
      Alert.alert('Error', `Failed to clear GPU cache: ${e?.message || 'Unknown error'}`);
    } finally {
      setClearing(false);
    }
  }, [downloadedImageModels, activeImageModelId]);

  return { clearing, handleClearCache };
}

/** Both settings surfaces display the same values that generation will use. */
export function useImageParameterSettings() {
  const { settings, updateSettings, activeImageModelId, downloadedImageModels } = useAppStore();
  const model = downloadedImageModels.find(item => item.id === activeImageModelId) ?? { id: 'legacy-image' };
  const defaults = mobileImageParameterDefaults(model);
  const parameters = resolveMobileImageParameters(model, settings);
  // Such a model keeps its own values in the shared per-model store, as on Desktop; the others share the global ones.
  const perModel = hasOwnImageParameters(model);
  const ownSize = 'backend' in model && model.backend === 'sd';
  const setParameter = (key: 'steps' | 'cfgScale' | 'size', value: number) => {
    if (perModel && (key !== 'size' || ownSize)) {
      updateSettings({ imageParameterOverrides: setImageParameterOverride(settings.imageParameterOverrides, model.id, key, value) });
      return;
    }
    if (key === 'steps') updateSettings({ imageSteps: value });
    else if (key === 'cfgScale') updateSettings({ imageGuidanceScale: value });
    else updateSettings({ imageWidth: value, imageHeight: value });
  };
  return {
    parameters,
    defaults,
    maxSize: mobileImageSizeLimit(model),
    setParameter,
    applyDefaults: () => {
      if (perModel) {
        const { [model.id]: _cleared, ...rest } = settings.imageParameterOverrides ?? {};
        updateSettings({ imageParameterOverrides: rest, ...(ownSize ? {} : { imageSteps: DEFAULT_IMAGE_STEPS, imageGuidanceScale: defaults.guidanceScale, imageWidth: defaults.size, imageHeight: defaults.size }) });
        return;
      }
      updateSettings({
        imageSteps: defaults.steps,
        imageGuidanceScale: defaults.guidanceScale,
        imageWidth: defaults.size,
        imageHeight: defaults.size,
      });
    },
  };
}
