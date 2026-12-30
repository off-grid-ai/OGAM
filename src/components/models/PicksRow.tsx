import React from 'react';
import { View, Text } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { formatFileSize } from '@offgrid/models';
import { TYPOGRAPHY, SPACING, TRACKING } from '../../constants';
import { AnimatedPressable } from '../AnimatedPressable';
import type { PickSlot } from '../../services/devicePicks';
import { cardSurface } from '../../theme/surface';
import { MadeByOffGrid } from '../ModelCardContent';

/**
 * Fast, Balanced and Quality for this phone, at the top of a models tab: three tiles side by side.
 * Three full-width rows spent a third of the screen on three names (screen review).
 */
const PICK_LABELS: Record<PickSlot, string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  best: 'Quality',
};

export type PickState =
  | { kind: 'download'; onDownload: () => void }
  | { kind: 'downloading'; progress: number }
  | { kind: 'use'; onUse: () => void }
  | {
      kind: 'active';
      next?: { label: string; icon: string; onPress: () => void };
    };

export interface PickItem {
  slot: PickSlot;
  name: string;
  sizeBytes: number;
  /** How much it helps, in two words: "Strong helper". */
  helper?: string;
  state: PickState;
  /** Off Grid AI built these files: its mark sits beside the size, as on the model cards. */
  madeByOffGrid?: boolean;
  /** Opens the model's page: its engines and sizes. The tile's own button stays the one-tap answer. */
  onOpen?: () => void;
}

export const PicksRow: React.FC<{ items: PickItem[]; testID?: string }> = ({ items, testID = 'device-picks' }) => {
  const styles = useThemedStyles(createStyles);
  if (items.length === 0) return null;
  return (
    <View style={styles.section} testID={testID}>
      <Text style={styles.sectionLabel}>For this phone</Text>
      <View style={styles.tiles}>
        {items.map(item => <PickCard key={item.slot} item={item} />)}
      </View>
    </View>
  );
};

/** One pick: a tile with its kind, the model, and its size beside the one action. */
const PickCard: React.FC<{ item: PickItem }> = ({ item }) => {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { slot, state } = item;
  const tid = (suffix: string) => `pick-${slot}-${suffix}`;
  let action: React.ReactNode;
  if (state.kind === 'download') {
    action = <IconAction icon="download" label={`Download ${item.name}`} onPress={state.onDownload} testID={tid('download')} />;
  } else if (state.kind === 'downloading') {
    action = <Text style={styles.progress} testID={tid('progress')}>{`${Math.round(state.progress * 100)}%`}</Text>;
  } else if (state.kind === 'use') {
    action = <IconAction icon="circle" label={`Use ${item.name}`} onPress={state.onUse} testID={tid('select')} />;
  } else if (state.next) {
    action = <IconAction icon={state.next.icon} label={state.next.label} onPress={state.next.onPress} testID={tid('next')} />;
  } else {
    action = <Icon name="check-circle" size={16} color={colors.primary} accessibilityLabel="In use" testID={tid('active')} />;
  }
  return (
    <View style={[styles.card, state.kind === 'active' && styles.cardActive]} testID={`pick-${slot}`}>
      {/* Behind the words, not around them: a screen reader still finds the tile's own button. */}
      {item.onOpen && (
        <AnimatedPressable style={styles.open} onPress={item.onOpen} accessibilityRole="button" accessibilityLabel={`${item.name}, engines and sizes`} testID={tid('open')}>
          {null}
        </AnimatedPressable>
      )}
      <View style={styles.words} pointerEvents="none">
        <Text style={styles.slot}>{PICK_LABELS[slot]}</Text>
        <Text style={styles.name} numberOfLines={2}>{item.name}</Text>
        {!!item.helper && <Text style={styles.helper} numberOfLines={2}>{item.helper}</Text>}
      </View>
      <View style={styles.footer} pointerEvents="box-none">
        <View style={styles.meta} pointerEvents="none">
          {item.madeByOffGrid && <MadeByOffGrid />}
          <Text style={styles.size}>{formatFileSize(item.sizeBytes)}</Text>
        </View>
        {action}
      </View>
    </View>
  );
};

const ICON_ACTION_FRAME = { width: 44, height: 44, margin: -14, alignItems: 'center' as const, justifyContent: 'center' as const }; // balance-ok: 44pt touch frame pulled back

const IconAction: React.FC<{ icon: string; label: string; onPress: () => void; testID: string }> = ({ icon, label, onPress, testID }) => {
  const { colors } = useTheme();
  return (
    // A 44 pt frame around the 16 pt glyph, pulled back so the row keeps its height (hand test 39: 17 pt).
    <AnimatedPressable onPress={onPress} accessibilityLabel={label} accessibilityRole="button" style={ICON_ACTION_FRAME} testID={testID}>
      <Icon name={icon} size={16} color={colors.textSecondary} />
    </AnimatedPressable>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  section: { marginBottom: SPACING.md },
  sectionLabel: {
    ...TYPOGRAPHY.label, textTransform: 'uppercase' as const, color: colors.textMuted,
    letterSpacing: TRACKING.label, marginBottom: SPACING.sm,
  },
  tiles: { flexDirection: 'row' as const, gap: SPACING.sm },
  card: {
    ...cardSurface(colors),
    flex: 1, gap: SPACING.xs, padding: SPACING.md, minHeight: 104,
  },
  cardActive: { backgroundColor: colors.selectedFill, borderColor: colors.primary },
  open: { position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0 },
  words: { flexGrow: 1, gap: SPACING.xs },
  slot: { ...TYPOGRAPHY.label, textTransform: 'uppercase' as const, color: colors.textMuted, letterSpacing: TRACKING.label },
  name: { ...TYPOGRAPHY.bodySmall, color: colors.text },
  helper: { ...TYPOGRAPHY.meta, color: colors.textSecondary, flexGrow: 1 },
  footer: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const },
  meta: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.xs },
  size: { ...TYPOGRAPHY.meta, color: colors.textMuted },
  progress: { ...TYPOGRAPHY.meta, color: colors.textSecondary },
});
