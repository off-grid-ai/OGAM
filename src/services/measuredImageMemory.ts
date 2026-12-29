/**
 * What picture models took while they drew, measured on real phones. A model or a path that is not here keeps
 * the estimate by file size and the free memory the load gate always leaves (hardware.ts, modelResidency).
 */

/** Where an iPhone draws. Android phones keep the estimate by file size. */
export type ImageMemoryPath = 'neuralEngine' | 'iphoneGpu' | 'android';

export interface MeasuredImageMemory {
  needMB: number;
  /** Free memory to leave on top, where the measurement showed it is not the usual 1 GB. */
  reserveMB?: number;
}

/** A Core ML model of ours: its Stable Diffusion version and whether it is the "Low RAM" variant. */
const PALETTIZED = /coreml-stable-diffusion-(v1-5|2-1-base)-palettized(_original)?$/;

export function measuredImageMemory(model: { id?: string }, path: ImageMemoryPath): MeasuredImageMemory | undefined {
  if (path === 'android') return undefined;
  const palettized = PALETTIZED.exec(model.id ?? '');
  if (!palettized) return undefined;
  const lowRam = !!palettized[2];
  if (path === 'neuralEngine') {
    // iPhone SE 3 (4 GB): 1,413 to 1,628 MB on the Neural Engine, and 2 to 3 times slower than the normal one. 29 Dec 2026.
    if (lowRam) return { needMB: 1900 };
    // iPhone SE 3 (4 GB): about 730 MB on the Neural Engine plus 20 to 115 in the app; drew 18 of 18, also with 500 MB left. 29 Dec 2026.
    return { needMB: 1000, reserveMB: 0 };
  }
  if (lowRam) return undefined;
  // iPhone 16 Pro (8 GB), graphics chip: the app rose to 2,692 MB with SD 2.1 and 2,460 MB with SD 1.5. 29 Dec 2026.
  return { needMB: palettized[1] === '2-1-base' ? 2950 : 2530 };
}

/** The "Low RAM" models take more memory and more time than the normal ones on the Neural Engine. */
export function isSlowerVariant(model: { id?: string }, path: ImageMemoryPath): boolean {
  return path === 'neuralEngine' && !!PALETTIZED.exec(model.id ?? '')?.[2];
}
