import type { ModelFile, SavedFileFacts } from '../../types';

/**
 * What only the list a file was picked from knows about it. It is saved with the download, so a model that
 * arrives after a restart or a retry is the model that was asked for: a LiteRT file whose name does not say it
 * reads pictures lost its vision and its context limit.
 */
export function savedFileFacts(from: Partial<ModelFile> | Record<string, unknown> | null | undefined): SavedFileFacts {
  const { keptProjectorFileName, liteRTVision, liteRTAudio, contextTokens } = (from ?? {}) as Record<string, unknown>;
  return {
    ...(typeof keptProjectorFileName === 'string' && keptProjectorFileName ? { keptProjectorFileName } : {}),
    ...(typeof liteRTVision === 'boolean' ? { liteRTVision } : {}),
    ...(typeof liteRTAudio === 'boolean' ? { liteRTAudio } : {}),
    ...(typeof contextTokens === 'number' && contextTokens > 0 ? { contextTokens } : {}),
  };
}
