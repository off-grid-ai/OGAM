import { useAppStore } from '../stores/appStore';

/**
 * Where each modality runs on this phone, in the words people see: the NPU, the GPU or the CPU.
 * Modality names follow the shared backend policy (@offgrid/models BackendModality).
 */
import type { ModalityPlacement } from '@offgrid/models';
import type { ModalityName, ProcessorPlace } from '../types';

export type { ModalityName, ProcessorPlace };

/** The shared result shape (@offgrid/models backend-policy), the same on Off Grid Desktop. */
export type { ModalityPlacement } from '@offgrid/models';

export function savedPlace(modality: ModalityName): ProcessorPlace | undefined {
  const place = useAppStore.getState().settings.modalityBackends?.[modality];
  // Only Fastest settings ever saved video's place, and it saved the CPU on every Adreno phone from before Wan
  // drew there through OpenCL (about 12 minutes a clip, not an hour). The video engine picks for itself.
  return modality === 'video' && place === 'cpu' ? undefined : place;
}

export function savePlacements(placements: readonly ModalityPlacement[]): void {
  const current = useAppStore.getState().settings.modalityBackends ?? {};
  const next = { ...current };
  for (const placement of placements)
    if (isPhoneModality(placement.modality)) next[placement.modality] = placement.place;
  useAppStore.getState().updateSettings({ modalityBackends: next });
}

const PHONE_MODALITIES: readonly string[] = ['llm', 'image', 'video', 'stt', 'tts', 'embeddings'];
function isPhoneModality(modality: string): modality is ModalityName {
  return PHONE_MODALITIES.includes(modality);
}

export const PLACE_LABEL: Record<ProcessorPlace, string> = { npu: 'NPU', gpu: 'GPU', cpu: 'CPU' };
