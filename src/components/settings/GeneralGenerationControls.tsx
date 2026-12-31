import React from 'react';
import { useTextGenerationSettings } from '../../hooks/useTextGenerationSettings';
import { useAppStore } from '../../stores';
import {
  BackendSelector,
  LiteRTBackendSelector,
  ModelLoadingModeSelector,
  ShowGenerationDetailsToggle,
} from './textGenAdvancedSections';

/** Shared defaults used by every generation settings surface. */
export const GeneralGenerationControls: React.FC = () => {
  const { isLiteRT } = useTextGenerationSettings();
  // An MLX model runs only on the graphics chip, so there is no chip to choose.
  const isMLX = useAppStore(s => s.downloadedModels.find(m => m.id === s.activeModelId)?.engine === 'mlx');
  const hardware = isLiteRT ? <LiteRTBackendSelector /> : <BackendSelector />;

  return (
    <>
      {isMLX ? null : hardware}
      <ModelLoadingModeSelector />
      <ShowGenerationDetailsToggle />
    </>
  );
};
