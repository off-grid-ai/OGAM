import React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { AppSheet } from '../../components/AppSheet';
import { VoiceModelsUpsell } from './VoiceModelsUpsell';
import { useSlot, SLOTS } from '../../bootstrap/slotRegistry';
import { useThemedStyles } from '../../theme';
import type { ThemeColors } from '../../theme';
import { proGateShown } from '../../services/analytics/analytics';
import { useGetPro } from '../../hooks/useGetPro';

type Props = {
  visible: boolean;
  onClose: () => void;
  onClosed?: () => void;
  onBackToModels?: () => void;
};

// The pro Voice panel is a ScrollView, which collapses to zero height inside a
// content-sized sheet. Give the content a definite height so it renders: 60% of the
// window as it is now (iPad and DeX windows resize while the app runs).
const PANEL_SHARE = 0.6;

/**
 * Voice (TTS) model picker — reuses the pro Voice panel (engine selection +
 * link to voice options) rendered via the modelsScreen.voiceTab slot. Renders an
 * empty-state line in free builds where the slot isn't registered.
 */
export const VoiceModelsSheet: React.FC<Props> = ({
  visible,
  onClose,
  onClosed,
  onBackToModels,
}) => {
  const styles = useThemedStyles(createStyles);
  const { height: windowHeight } = useWindowDimensions();
  const getPro = useGetPro();
  // Reactive: picks up the pro Voice panel live when Pro is activated at runtime
  // (loadProFeatures registers the slot), without needing an app restart.
  const VoicePanel = useSlot(SLOTS.modelsScreenVoiceTab);

  // Free build: show the same Pro upsell the Models → Voice tab uses, instead of
  // a dead-end "not available" line. Close the sheet first so the Pro screen
  // isn't presented while this bottom sheet is still dismissing (iOS).
  const handleGetPro = () => {
    proGateShown('voice');
    onClose();
    getPro('voice-sheet');
  };

  return (
    <AppSheet
      sheet="voice-models"
      visible={visible}
      onClose={onClose}
      onClosed={onClosed}
      onBackPress={onBackToModels}
      title="VOICE MODEL"
      enableDynamicSizing
    >
      <View style={[styles.content, { height: Math.round(windowHeight * PANEL_SHARE) }]}>
        {VoicePanel ? <VoicePanel /> : <VoiceModelsUpsell onGetPro={handleGetPro} />}
      </View>
    </AppSheet>
  );
};

const createStyles = (_colors: ThemeColors) => ({
  content: {},
});
