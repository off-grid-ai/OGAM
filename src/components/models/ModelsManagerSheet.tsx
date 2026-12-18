import React, { useRef, useState } from 'react';
import { View, Text } from 'react-native';
import { TouchableOpacity } from '../Touchable';
import { LoadingDots } from '../LoadingDots';
import Icon from 'react-native-vector-icons/Feather';
import { AppSheet } from '../../components/AppSheet';
import { AnimatedPressable } from '../../components/AnimatedPressable';
import { ListGroup } from '../ListGroup';
import { useTheme, useThemedStyles } from '../../theme';
import { useFeatureOn } from '../../hooks/useFeatureSwitch';
import type { ThemeColors } from '../../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../../constants';
import { useResidentRows, ejectResident, type ModelRowLabels, type ModelRowType } from './useResidentRows';
import { remoteServerManager } from '../../services/remoteServerManager';
import { useRemoteServerStore } from '../../stores/remoteServerStore';
import logger from '../../utils/logger';
import type { ReadinessAction } from '@offgrid/features';
import { ReadinessLine } from '../ReadinessLine';
import { useReadinessAction } from '../../hooks/useReadinessAction';
import { useTextModelReadiness } from '../../hooks/useTextModelReadiness';

// Defined in useResidentRows (breaks the sheet<->hook import cycle); re-exported here so existing
// consumers (Home, Chat, ModelsSummaryRow) keep importing it from the sheet.
export type { ModelRowLabels, ModelRowType };

/** Minimal loading shape so this sheet is screen-agnostic (home + chat). */
type LoadingState = { isLoading: boolean; type?: string | null };

type RowDef = { type: ModelRowType; icon: string; label: string };

const ROWS: RowDef[] = [
  { type: 'text', icon: 'message-square', label: 'Text' },
  { type: 'image', icon: 'image', label: 'Image' },
  { type: 'video', icon: 'video', label: 'Video' },
  { type: 'voice', icon: 'volume-2', label: 'Voice' },
  { type: 'speech', icon: 'mic', label: 'Transcription' },
  { type: 'search', icon: 'search', label: 'Search' },
];

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Fired once the sheet has fully closed — used to open a picker safely after. */
  onClosed?: () => void;
  labels: ModelRowLabels;
  /** Rows whose active selection lives on a REMOTE server (gateway) — shown with a cloud marker,
   *  matching the chat header's remote indicator, so a remote model is never mistaken for local. */
  remote?: Partial<Record<ModelRowType, boolean>>;
  /** Downloaded models per kind. A kind with none chosen says how many wait on the device
   *  (moved here from Home's chips, which mixed a link, a selector and counts). */
  counts?: Partial<Record<ModelRowType, number>>;
  loadingState: LoadingState;
  isEjecting: boolean;
  hasActiveModel: boolean;
  onOpenRow: (type: ModelRowType) => void;
  onEject: () => void;
};

/**
 * Bottom sheet that manages all four model types via progressive disclosure: a
 * compact row per type showing the current selection; tapping a row opens that
 * type's picker.
 */
export const ModelsManagerSheet: React.FC<Props> = ({
  visible,
  onClose,
  onClosed,
  labels,
  remote,
  counts,
  loadingState,
  isEjecting,
  hasActiveModel,
  onOpenRow,
  onEject,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  // Images or Video switched off in Settings › Features: its row goes with it, as its Home chip did.
  const imagesOn = useFeatureOn('images');
  const videoOn = useFeatureOn('video');
  const rows = ROWS.filter(({ type }) => (type !== 'image' || imagesOn) && (type !== 'video' || videoOn));
  // Residency projection from the owning service (what is ACTUALLY in RAM) — the sheet is the
  // residency surface: a RAM chip + per-row eject on resident rows (agreed design 2026-07-14).
  const residentByRow = useResidentRows(visible);
  const [ejectingRow, setEjectingRow] = useState<ModelRowType | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // No chat model, or its computer is asleep: say so above the rows with the step (a dash said nothing).
  const text = useTextModelReadiness();
  const runReadiness = useReadinessAction({ onChooseModel: () => onOpenRow('text'), onRetry: text.retry });
  const pendingReadiness = useRef<ReadinessAction | null>(null);
  const onReadinessAction = (action: ReadinessAction) => {
    if (action.kind === 'retry') return runReadiness(action);
    if (action.kind === 'choose-model') return onOpenRow('text');
    // Models is a screen under this sheet: close first, then go.
    pendingReadiness.current = action;
    onClose();
  };
  const handleClosed = () => {
    const action = pendingReadiness.current;
    pendingReadiness.current = null;
    if (action) runReadiness(action);
    onClosed?.();
  };
  const ejectRow = (row: ModelRowType) => {
    const resident = residentByRow[row];
    if (!resident || ejectingRow) return;
    setEjectingRow(row);
    logger.log(`[MODEL-SM] sheet eject → ${resident.type} (${resident.key}) ~${(resident.sizeMB / 1024).toFixed(1)}GB`);
    ejectResident(resident)
      .catch(err =>
        logger.log(`[MODEL-SM] sheet eject ${resident.key} failed:`, err),
      )
      .finally(() => setEjectingRow(null));
  };
  const refreshModels = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      const servers = remoteServerManager.getServers();
      if (servers.length === 0) {
        setRefreshError('No remote servers saved.');
        return;
      }
      const failed: string[] = [];
      for (const server of servers) {
        const result = await remoteServerManager.testConnection(server.id);
        if (!result.success) {
          failed.push(server.name);
          const selection = useRemoteServerStore.getState();
          if (selection.activeServerId === server.id) {
            remoteServerManager.clearActiveRemoteTextModel();
          }
          (['image', 'video', 'transcription', 'voice'] as const).forEach(category => {
            if (selection.activeRemoteMediaServerIds[category] === server.id) {
              remoteServerManager.clearActiveRemoteMediaModel(category);
            }
          });
        }
      }
      if (failed.length > 0) setRefreshError(`Could not refresh ${failed.join(', ')}.`);
    } catch (error) {
      logger.log('[MODEL-SM] remote model refresh failed:', error);
      setRefreshError('Could not refresh remote models.');
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <AppSheet
      sheet="models-manager"
      visible={visible}
      onClose={onClose}
      onClosed={handleClosed}
      title="Models"
      enableDynamicSizing
    >
      <View style={styles.content}>
        <ReadinessLine readiness={text.readiness} onAction={onReadinessAction} testID="models-text-readiness" />
        <ListGroup>
        {rows.map(row => {
          const isLoading =
            loadingState.isLoading && loadingState.type === row.type;
          const chosen = labels[row.type] ?? '—';
          const isSet = chosen && chosen !== '—';
          const waiting = counts?.[row.type] ?? 0;
          const value = isSet || waiting === 0 ? chosen : `${waiting} downloaded`;
          const resident = residentByRow[row.type];
          return (
            <AnimatedPressable
              key={row.type}
              style={styles.row}
              hapticType="selection"
              testID={`models-row-${row.type}`}
              onPress={() => onOpenRow(row.type)}
            >
              <Icon name={row.icon} size={16} color={colors.textMuted} />
              <Text style={styles.label}>{row.label}</Text>
              {/* Fixed-width eject column right of the label so all four rows align; empty when not resident. */}
              <View style={styles.ejectSlot}>
                {resident &&
                  (ejectingRow === row.type ? (
                    <LoadingDots color={colors.textMuted} />
                  ) : (
                    <TouchableOpacity
                      testID={`models-row-${row.type}-eject`}
                      accessibilityRole="button"
                      accessibilityLabel={`Eject ${row.label} model from memory`}
                      style={styles.ejectButton}
                      onPress={() => ejectRow(row.type)}
                    >
                      <Icon name="power" size={14} color={colors.textSecondary} style={styles.ejectGlyph} />
                    </TouchableOpacity>
                  ))}
              </View>
              <View style={styles.valueGroup}>
                {resident && (
                  <View
                    testID={`models-row-${row.type}-ram`}
                    style={styles.ramChip}
                  >
                    <Text
                      style={styles.ramChipText}
                    >{`${(resident.sizeMB / 1024).toFixed(1)} GB`}</Text>
                  </View>
                )}
                <Text
                  style={[styles.value, isSet && styles.valueSet]}
                  numberOfLines={1}
                >
                  {isLoading ? 'Loading…' : value}
                </Text>
                {!!remote?.[row.type] && isSet && (
                  <Icon name="cloud" size={12} color={colors.textMuted} testID={`models-row-${row.type}-remote`} />
                )}
              </View>
              {isLoading
                ? <LoadingDots color={colors.textMuted} />
                : <Icon name="chevron-right" size={16} color={colors.textMuted} />}
            </AnimatedPressable>
          );
        })}
        </ListGroup>

        <View style={styles.actions}>
          {hasActiveModel && (
            <AnimatedPressable
              style={styles.actionButton}
              hapticType="impactMedium"
              disabled={isEjecting || loadingState.isLoading || isRefreshing}
              onPress={onEject}
              accessibilityRole="button"
              accessibilityLabel="Eject all models"
            >
              {isEjecting
                ? <LoadingDots color={colors.textMuted} />
                : <Icon name="power" size={14} color={colors.textSecondary} />}
              <Text style={styles.ejectText}>Eject all models</Text>
            </AnimatedPressable>
          )}
          {!hasActiveModel && <View style={styles.actionButton} />}
          <AnimatedPressable
            style={styles.actionButton}
            hapticType="selection"
            disabled={isRefreshing || isEjecting}
            onPress={refreshModels}
            accessibilityRole="button"
            accessibilityLabel="Refresh models"
            testID="models-refresh-remote"
          >
            {isRefreshing
              ? <LoadingDots color={colors.textMuted} />
              : <Icon name="refresh-cw" size={14} color={colors.textSecondary} />}
            <Text style={styles.refreshText}>Refresh models</Text>
          </AnimatedPressable>
        </View>
        {refreshError && <Text style={styles.refreshError}>{refreshError}</Text>}
      </View>
    </AppSheet>
  );
};

const createStyles = (colors: ThemeColors) => ({
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.md,
    gap: SPACING.sm as number,
  },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.md,
    // A row of the one grouped surface (ListGroup draws the hairlines).
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.md,
  },
  label: {
    ...TYPOGRAPHY.label,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
    // Fits the longest kind, TRANSCRIPTION, on one line.
    width: 88,
  },
  // Fixed-width control column right of the label — all four rows align whether or not resident.
  // A 44 pt frame in the fixed column, pulled back so the rows keep their height.
  ejectButton: { width: 44, height: 44, marginHorizontal: -11, marginVertical: -15, alignItems: 'center' as const, justifyContent: 'center' as const }, // balance-ok: 44pt touch frame pulled back
  ejectSlot: {
    width: 22,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  ejectGlyph: { opacity: 0.8 },
  ramChip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACING.xs,
    paddingVertical: 1,
  },
  ramChipText: { ...TYPOGRAPHY.label, color: colors.textMuted },
  // Right-aligned value cluster: the name (shrinks/ellipsizes) with the remote cloud hugging its
  // right edge at the minimum token gap (xs) — the marker reads as part of the name, not the row.
  valueGroup: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'flex-end' as const,
    gap: SPACING.xs,
  },
  value: {
    ...TYPOGRAPHY.body,
    color: colors.textMuted,
    flexShrink: 1,
    textAlign: 'right' as const,
  },
  valueSet: { color: colors.text },
  actions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginTop: SPACING.sm,
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.sm,
    paddingVertical: SPACING.md,
  },
  ejectText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  refreshText: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  refreshError: { ...TYPOGRAPHY.bodySmall, color: colors.error },
});
