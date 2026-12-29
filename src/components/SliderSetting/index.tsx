import React, { useRef, useState } from 'react';
import { View, Text, TextInput, StyleSheet, Platform, type AccessibilityActionEvent } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import Slider from '@react-native-community/slider';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme } from '../../theme';
import { TYPOGRAPHY, SPACING, FONTS, RADIUS } from '../../constants';
import { textSizedStyles } from '../../theme/textSize';

interface SliderSettingProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Decimal places for the committed value. Defaults to 2 when step < 1, else 0. */
  decimals?: number;
  /** Formats the value shown in the header. */
  formatValue?: (value: number) => string;
  /** Hide exact numeric entry when slider positions represent named choices. */
  allowValueEditing?: boolean;
  description?: string;
  warning?: string | null;
  warningColor?: string;
  onChange: (value: number) => void;
  testID?: string;
  /** Tighter rhythm for sliders inside the in-chat settings sheet. */
  compact?: boolean;
  /** Offered when the setting has an automatic value the person replaced: one icon puts it back. */
  onReset?: () => void;
  /** Names the reset for screen readers, e.g. "Use automatic threads". */
  resetLabel?: string;
}

const READER_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }];

/**
 * The slider as a screen reader meets it: the setting's name, its value, and swipes that move it in
 * about 20 stops, never less than one step. The native slider reports no drag for those moves, so
 * they are committed here.
 */
const ReaderAdjustable: React.FC<React.PropsWithChildren<
  Pick<SliderSettingProps, 'label' | 'value' | 'min' | 'max' | 'step' | 'testID'> & {
    display: string;
    onMove: (value: number) => void;
  }
>> = ({ label, value, min, max, step, testID, display, onMove, children }) => {
  const stop = Math.max(step, Math.ceil((max - min) / 20 / step) * step);
  const onAction = ({ nativeEvent: { actionName } }: AccessibilityActionEvent) => {
    if (actionName === 'increment') onMove(value + stop);
    if (actionName === 'decrement') onMove(value - stop);
  };
  return (
    <View
      testID={testID ? `${testID}-adjust` : undefined}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: display }}
      accessibilityActions={READER_ACTIONS}
      onAccessibilityAction={onAction}
    >
      {children}
    </View>
  );
};

/**
 * A single numeric setting control: a draggable slider for quick changes, with
 * a live value you can tap to type an exact number (clamped to min/max) for
 * precise adjustment. Shared across every generation/model/TTS settings screen
 * so they stay consistent.
 */
export const SliderSetting: React.FC<SliderSettingProps> = ({
  label,
  value,
  min,
  max,
  step,
  decimals,
  formatValue,
  allowValueEditing = true,
  description,
  warning,
  warningColor,
  onChange,
  testID,
  compact = false,
  onReset,
  resetLabel = 'Use automatic value',
}) => {
  const styles = useStyles();
  const { colors } = useTheme();
  const dp = decimals ?? (step < 1 ? 2 : 0);

  // While dragging, track the value locally so the label updates live without
  // writing to the store on every gesture frame (commit happens on release).
  const [dragValue, setDragValue] = useState<number | null>(null);
  const dragging = useRef(false);
  const shown = dragValue ?? value;

  // Tap-to-edit: tap the value to type an exact number.
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');

  const clamp = (v: number) => Math.min(max, Math.max(min, v));

  // Slider drag snaps to the step grid; typed input keeps full precision (dp).
  const commitFromSlider = (v: number) => {
    const snapped = Math.round(v / step) * step;
    onChange(parseFloat(clamp(snapped).toFixed(dp)));
  };

  const startEdit = () => {
    setEditText(String(parseFloat(value.toFixed(dp))));
    setEditing(true);
  };

  const commitEdit = () => {
    const parsed = parseFloat(editText);
    if (!Number.isNaN(parsed)) {
      onChange(parseFloat(clamp(parsed).toFixed(dp)));
    }
    setEditing(false);
  };

  const display = formatValue ? formatValue(shown) : shown.toFixed(dp);

  return (
    <View style={[styles.group, compact && styles.compactGroup]}>
      <View style={[styles.header, compact && styles.compactHeader]}>
        <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        {onReset && !editing ? (
          <TouchableOpacity
            testID={testID ? `${testID}-reset` : undefined}
            onPress={onReset}
            accessibilityRole="button"
            accessibilityLabel={resetLabel}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.reset}
          >
            <Icon name="rotate-ccw" size={14} color={colors.textMuted} />
          </TouchableOpacity>
        ) : null}
        {allowValueEditing && editing ? (
          <TextInput
            testID={testID ? `${testID}-input` : undefined}
            style={[styles.value, { color: colors.text, borderColor: colors.heroBorder, backgroundColor: colors.surface }]}
            value={editText}
            onChangeText={setEditText}
            onSubmitEditing={commitEdit}
            onBlur={commitEdit}
            keyboardType={dp > 0 ? 'decimal-pad' : 'number-pad'}
            autoFocus
            selectTextOnFocus
            returnKeyType="done"
          />
        ) : allowValueEditing ? (
          <TouchableOpacity
            testID={testID ? `${testID}-value-button` : undefined}
            onPress={startEdit}
            accessibilityRole="button"
            accessibilityLabel={`${label}, ${display}`}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text
              testID={testID ? `${testID}-value` : undefined}
              style={[styles.value, styles.valueBare, { color: colors.text }]}
            >
              {display}
            </Text>
          </TouchableOpacity>
        ) : (
          <Text
            testID={testID ? `${testID}-value` : undefined}
            style={[styles.value, styles.valueBare, { color: colors.text }]}
          >
            {display}
          </Text>
        )}
      </View>

      {description ? (
        <Text style={[styles.description, compact && styles.compactDescription, { color: colors.textSecondary }]}>{description}</Text>
      ) : null}
      {warning ? (
        <Text style={[styles.description, compact && styles.compactDescription, { color: warningColor ?? colors.error }]}>{warning}</Text>
      ) : null}

      <ReaderAdjustable
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        testID={testID}
        display={display}
        onMove={commitFromSlider}
      >
        <Slider
          testID={testID ? `${testID}-slider` : undefined}
          // Android would stop on this one too, with no name. The labelled control around it is the one to read.
          importantForAccessibility="no"
          style={[styles.slider, compact && styles.compactSlider]}
          minimumValue={min}
          maximumValue={max}
          step={step}
          value={value}
          onSlidingStart={() => {
            dragging.current = true;
          }}
          onValueChange={(v) => {
            // Native value updates can emit after typed input commits. Only a
            // user drag may override the value supplied by the settings store.
            if (dragging.current) setDragValue(v);
          }}
          onSlidingComplete={(v) => {
            dragging.current = false;
            setDragValue(null);
            commitFromSlider(v);
          }}
          // A calm grey slider (desktop's): the value, not colour, says where it is; emerald is for the
          // one main action and what is in use.
          minimumTrackTintColor={colors.textSecondary}
          maximumTrackTintColor={colors.surfaceLight}
          // The platform's own knob (white, softly shadowed on iOS): calm, not a dark capsule.
          thumbTintColor={Platform.OS === 'ios' ? undefined : colors.textSecondary}
        />
      </ReaderAdjustable>
    </View>
  );
};

const useStyles = textSizedStyles({
  group: {
    marginBottom: SPACING.lg,
  },
  compactGroup: {
    marginBottom: SPACING.sm,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.sm,
  },
  compactHeader: {
    marginBottom: SPACING.xs,
  },
  label: {
    ...TYPOGRAPHY.body,
    flexShrink: 1,
    marginRight: SPACING.sm,
  },
  reset: {
    marginLeft: 'auto',
    marginRight: SPACING.sm,
  },
  // A figure in Mono on a hairline field, not an emerald pill.
  value: {
    ...TYPOGRAPHY.body,
    fontFamily: FONTS.mono,
    fontWeight: '400',
    minWidth: 72,
    textAlign: 'center',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  // The value as a figure on its own (no box) until you tap to type one. It ends on the card's right
  // edge, so "50" and "512x512" line up (centred in the 72 pt box, a short value sat inside it).
  valueBare: { borderWidth: 0, textAlign: 'right', paddingHorizontal: 0 },
  description: {
    ...TYPOGRAPHY.bodySmall,
    marginBottom: SPACING.md,
  },
  compactDescription: {
    marginBottom: SPACING.xs,
  },
  slider: {
    width: '100%',
    height: 40,
  },
  compactSlider: {
    height: 32,
  },
});
