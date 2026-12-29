import { useAppStore } from '../stores';
import { INFERENCE_BACKENDS, type InferenceBackend } from '../types';
import { forgetAcceleratorCrashes } from './acceleratorCrashes';

/** The person picks where text models run. Picking a chip that crashed before gives it another try. */
export async function chooseTextHardware(backend: InferenceBackend): Promise<void> {
  useAppStore.getState().updateSettings({ inferenceBackend: backend });
  useAppStore.getState().setTextHardwarePicked();
  if (!(await forgetAcceleratorCrashes(backend))) return;
  // The loaded model runs on the CPU although this chip was chosen: say so, or the next message sees
  // no change and does not reload it.
  const { loadedSettings, setLoadedSettings } = useAppStore.getState();
  if (loadedSettings) setLoadedSettings({ ...loadedSettings, inferenceBackend: INFERENCE_BACKENDS.CPU });
}
