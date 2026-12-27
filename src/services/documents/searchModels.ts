import { useEffect, useState } from 'react';
import { hardwareService } from '../hardware';
import { NPU_SEARCH_MODEL, RECOMMENDED_EMBEDDING_MODELS } from '../huggingFaceModelBrowser';

type SearchModel = (typeof RECOMMENDED_EMBEDDING_MODELS)[number] | typeof NPU_SEARCH_MODEL;

/** The search models this phone can run: the NPU one only where the chip takes its file. */
export async function searchModelsForPhone(): Promise<readonly SearchModel[]> {
  return (await hardwareService.runsNpuSearch()) ? [NPU_SEARCH_MODEL, ...RECOMMENDED_EMBEDDING_MODELS] : RECOMMENDED_EMBEDDING_MODELS;
}

export function useSearchModelsForPhone(): readonly SearchModel[] {
  const [models, setModels] = useState<readonly SearchModel[]>(RECOMMENDED_EMBEDDING_MODELS);
  useEffect(() => {
    let current = true;
    searchModelsForPhone().then(found => { if (current) setModels(found); }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  return models;
}
