import React from 'react';
import { Text, View } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import { LoadingDots } from '../LoadingDots';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { remoteServerManager } from '../../services/remoteServerManager';
import { useTheme } from '../../theme';
import { textSizedStyles } from '../../theme/textSize';

/**
 * The trailing control of a remote model row while that model loads on the server. Loading has no
 * deadline and a server may never answer, so the row offers Stop: the request is closed and the
 * selection stays as it was.
 */
export const ModelSwitchStop: React.FC<{ testID?: string; onStop?: () => void }> = ({ testID, onStop }) => {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <LoadingDots color={colors.primary} testID={testID} />
      <TouchableOpacity
        // A picker whose change runs elsewhere (the search model) passes its own stop.
        onPress={() => (onStop ? onStop() : remoteServerManager.stopModelSwitch())}
        accessibilityRole="button"
        accessibilityLabel="Stop loading this model"
        hitSlop={8}
        testID="model-switch-stop"
      >
        <Text style={[styles.label, { color: colors.primary }]}>Stop</Text>
      </TouchableOpacity>
    </View>
  );
};

const useStyles = textSizedStyles({
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  label: { ...TYPOGRAPHY.label },
});
