import { useEffect, useState } from 'react';
import { knownModelHeader, readModelHeader } from '../services/modelHeader';
import type { DownloadedModel } from '../types';

/** A GGUF model's own header, or null until it is read. It draws the screen again when it comes. */
export function useModelHeader(model: Pick<DownloadedModel, 'engine' | 'filePath'> | null | undefined): Record<string, unknown> | null {
  const path = model?.engine === 'llama' ? model.filePath : undefined;
  const [, setRead] = useState<string>();
  useEffect(() => {
    let current = true;
    if (path && !knownModelHeader(path)) readModelHeader(path).then(() => { if (current) setRead(path); });
    return () => { current = false; };
  }, [path]);
  return knownModelHeader(path);
}
