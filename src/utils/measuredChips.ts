import type { DownloadedModel, InferenceBackend } from '../types';

/** What "Measure and apply" found for one model. */
export interface MeasuredChips {
  /** Answered wrongly where the CPU was right: cannot be chosen, and the model does not load on it. */
  wrong: InferenceBackend[];
  /** Could not be measured (would not load, stopped, or ran out of time). Can be chosen. */
  unmeasured: InferenceBackend[];
  /** The one that finished a turn first. Missing on a model measured before 0.0.137. */
  fastest?: InferenceBackend;
}

const NOTHING_MEASURED: MeasuredChips = { wrong: [], unmeasured: [] };

export const chipsMeasuredFor = (all: Record<string, MeasuredChips>, modelId: string | null): MeasuredChips =>
  (modelId ? all[modelId] : undefined) ?? NOTHING_MEASURED;

/** The setting is one for the phone, so it can still name a chip that gets this model wrong. */
export function chipAnswersModelWrongly(
  state: { measuredChips: Record<string, MeasuredChips>; downloadedModels: DownloadedModel[] },
  modelPath: string,
  chip: InferenceBackend,
): boolean {
  const model = state.downloadedModels.find(item => item.filePath === modelPath);
  return !!model && chipsMeasuredFor(state.measuredChips, model.id).wrong.includes(chip);
}
