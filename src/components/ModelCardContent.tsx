import React from 'react';
import { View, Text, Image, StyleSheet, useWindowDimensions } from 'react-native';
import { TouchableOpacity } from './Touchable';
import { LoadingDots } from './LoadingDots';
import Icon from 'react-native-vector-icons/Feather';
import MaterialIcon from 'react-native-vector-icons/MaterialIcons';
import { useThemedStyles, useTheme } from '../theme';
import type { ThemeColors } from '../theme';
import { TEXT_SIZE, useTextSize } from '../theme/textSize';
import { createStyles } from './ModelCard.styles';
import { ModelCredibility } from '../types';
import { triggerHaptic } from '../utils/haptics';

import { EngineTag } from './EngineTag';
import { formatFileSize, type ChatEngine } from '@offgrid/models';
import { RADIUS, SPACING, TYPOGRAPHY } from '../constants';
const OFF_GRID_LOGO = require('../assets/logo.png');

/** The app's own mark beside a model Off Grid AI made: small, no words on the row. */
export const MadeByOffGrid: React.FC = () => (
  <Image
    source={OFF_GRID_LOGO}
    style={markStyles.mark}
    accessibilityLabel="Made by Off Grid AI"
    accessibilityRole="image"
    testID="made-by-off-grid"
  />
);

const markStyles = StyleSheet.create({ mark: { width: 12, height: 12, borderRadius: RADIUS.xs } });

interface CredibilityInfo {
  color: string;
  label: string;
}

// ── Compact header (name + author tag + optional downloads + description + type badges) ──

export interface RecommendedConfig {
  pillLabel?: string;
  /** An extra descriptive line for a curated/recommended model (e.g. "Up to 2x
   *  faster than CPU via GPU"). Rendered as part of the SAME common description
   *  line as every other card — not a separately coloured/positioned highlight. */
  highlightText?: string;
  // Additional curated facts shown with the model facts in compact mode.
  chips?: string[];
}

/** What a card's badge row shows. `predicted` softens the labels ("likely") for a guess from the
 *  name; the speed badges are catalog facts: a mixture-of-experts active size and an MTP head. */
export interface ModelCardCapabilities {
  tools?: boolean;
  thinking?: boolean;
  vision?: boolean;
  predicted?: boolean;
  moeActiveB?: number;
  mtp?: boolean;
}

interface DenseModelCardContentProps {
  engine?: ChatEngine;
  model: {
    name: string;
    author: string;
    description?: string;
    downloads?: number;
    modelType?: 'text' | 'vision' | 'code';
    paramCount?: number;
    minRamGB?: number;
  };
  fileSize: number;
  quantization?: string;
  isVisionModel: boolean;
  supportsAcceleration?: boolean;
  recommended?: RecommendedConfig;
  isTrending?: boolean;
  credibilitySource?: ModelCredibility['source'];
  credibilityLabel?: string;
  /** The model you talk to: its row says "In use" in words, not only a tint. */
  isActive?: boolean;
  incompatibleReason?: string;
  facts?: string[];
  /** A sentence about this model right now, on its own line so it is never cut. */
  note?: string;
  capabilities?: ModelCardCapabilities;
  sourceBadge?: string;
  nameTestID?: string;
  factsTestID?: string;
}

/**
 * Dense rows use typography for hierarchy instead of a cluster of badges. The
 * name and outcome stay primary; technical facts share one scannable line.
 */
export const DenseModelCardContent: React.FC<DenseModelCardContentProps> = ({
  engine,
  model,
  fileSize,
  quantization,
  isVisionModel,
  recommended,
  credibilitySource,
  credibilityLabel,
  incompatibleReason,
  isActive: _isActive,
  facts: additionalFacts = [],
  note,
  capabilities,
  sourceBadge,
  nameTestID,
  factsTestID,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  // The badge's own height, at the text size set on the phone and the one set in the app.
  const { fontScale } = useWindowDimensions();
  const badgeLine = (TYPOGRAPHY.meta.lineHeight * useTextSize() * fontScale) / TEXT_SIZE.normal + 2 * SPACING.xxs;
  // An upload with no words of its own is described by its kind, which the Vision badge already says.
  const description = cardDescription(model.description === 'Vision' && capabilities?.vision ? undefined : model.description, recommended?.highlightText);
  // "Code" says what a model is good at; "Text" and "Vision" repeat what the icons already say.
  const goodAt = model.modelType === 'code' ? 'Code' : undefined;
  // Only what differs between cards and helps a choice: size, the model's own facts, and the fit.
  // Download counts, the "Text" type and the NPU/GPU chip repeated on nearly every card; the
  // backend choice is made once in settings ("Use fastest settings").
  const facts = [...new Set([
    fileSize > 0 ? formatFileSize(fileSize) : undefined,
    quantization && quantization !== 'Unknown' ? quantization : undefined,
    goodAt,
    model.paramCount ? `${model.paramCount}B params` : undefined,
    ...(recommended?.chips ?? []),
    ...additionalFacts,
    incompatibleReason,
  ].filter((value): value is string => !!value))];
  const hasVerifiedMark =
    credibilitySource === 'verified-quantizer' || credibilitySource === 'official';
  // Who published a model is shown as one verified mark, not a name on every card.
  const sourceLabels = [
    credibilitySource && credibilitySource !== 'community' && credibilitySource !== 'offgrid' && !hasVerifiedMark
      ? credibilityLabel
      : undefined,
  ].filter((value): value is string => !!value);

  return (
    <>
      <View style={styles.denseTitleRow}>
        {credibilitySource === 'offgrid' && <MadeByOffGrid />}
        {/* The verified mark sits right after the name, so it is in the same place on every row; at the
            row's far edge it moved with whatever the row's action was (screen review). */}
        <Text style={styles.denseName} numberOfLines={1} testID={nameTestID}>{model.name}</Text>
        {engine && <EngineTag engine={engine} />}
        <View style={styles.denseSourceGroup}>
          {sourceBadge === 'Remote' ? <Icon name="cloud" size={14} color={colors.textMuted} accessibilityLabel="Remote model" />
            : sourceBadge ? <Text style={styles.denseSource}>{sourceBadge}</Text> : null}
          {hasVerifiedMark && (
            <MaterialIcon
              name="verified"
              size={12}
              color={colors.textMuted}
              accessibilityLabel={credibilitySource === 'official' ? 'Official' : 'Verified'}
            />
          )}
          {sourceLabels.length > 0 && <Text style={styles.denseSource} numberOfLines={1}>
            {sourceLabels.join(' · ')}
          </Text>}

        </View>
      </View>
      {!!description && (
        <Text style={styles.denseDescription} numberOfLines={1}>{description}</Text>
      )}
      {/* Facts and what it can do share one line, so a row is three short lines, not four. */}
      <View style={styles.denseMetaRow}>
        {facts.length > 0 && (
          <Text style={styles.denseMeta} numberOfLines={1} testID={factsTestID}>{facts.join(' · ')}</Text>
        )}
        {/* One line high: a label that does not fit wraps out of sight whole, never cut mid-word. */}
        <View style={[styles.denseBadges, { maxHeight: badgeLine }]}>
          <CapabilityBadges capabilities={capabilities} isVisionModel={isVisionModel} />
        </View>
      </View>
      {!!note && <Text style={styles.denseDescription}>{note}</Text>}
    </>
  );
};


/** What the speed badges say, in words: the badges' own labels and the card's accessibility hint,
 *  since a screen reader focuses the whole card and does not reach the badges inside it. */
function speedDescriptions(capabilities?: ModelCardCapabilities): string[] {
  return [
    capabilities?.moeActiveB ? `Mixture of experts: runs like a ${capabilities.moeActiveB}B model` : undefined,
    capabilities?.mtp ? 'MTP: replies faster' : undefined,
  ].filter((text): text is string => !!text);
}

/** The speed descriptions as one accessibility hint for the whole card, or none. */
export function speedHint(capabilities?: ModelCardCapabilities): string | undefined {
  return speedDescriptions(capabilities).join('. ') || undefined;
}

/** The badge row: what makes a model fast for its size first, then what it can do. Each badge names
 *  itself in a word: an eye, a wrench and a bolt alone meant nothing to a new user. One tone, no
 *  colour-coding (brand: emerald is the only accent). */
export const CapabilityBadges: React.FC<{ capabilities?: ModelCardCapabilities; isVisionModel: boolean }> = ({ capabilities, isVisionModel }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const vision = capabilities?.vision || isVisionModel;
  if (!vision && !capabilities?.tools && !capabilities?.thinking && !capabilities?.moeActiveB && !capabilities?.mtp) return null;
  // Always an icon and a short word, so every row reads the same way (Mac, 2026-11-30: icons alone on
  // some rows and words on others read as a bug). The words are short so three fit on one line.
  return (
    <View style={styles.capabilityRow}>
      {!!capabilities?.moeActiveB && <View style={styles.capabilityBadge} accessibilityLabel={speedDescriptions({ moeActiveB: capabilities.moeActiveB })[0]}>
        <Icon name="layers" size={13} color={colors.textSecondary} />
        <Text style={styles.capabilityText}>Fast for its size</Text>
      </View>}
      {capabilities?.mtp && <View style={styles.capabilityBadge} accessibilityLabel={speedDescriptions({ mtp: true })[0]}>
        <Icon name="fast-forward" size={13} color={colors.textSecondary} />
        <Text style={styles.capabilityText}>Faster replies</Text>
      </View>}
      {vision && <View style={styles.capabilityBadge} accessibilityLabel="Vision">
        <Icon name="eye" size={13} color={colors.textSecondary} />
        <Text style={styles.capabilityText}>Vision</Text>
      </View>}
      {capabilities?.tools && <View style={styles.capabilityBadge} accessibilityLabel={capabilities.predicted ? 'Tool calling likely' : 'Tool calling'}>
        <Icon name="tool" size={13} color={colors.textSecondary} />
        <Text style={styles.capabilityText}>Tools</Text>
      </View>}
      {capabilities?.thinking && <View style={styles.capabilityBadge} accessibilityLabel={capabilities.predicted ? 'Thinking likely' : 'Thinking'}>
        <Icon name="zap" size={13} color={colors.textSecondary} />
        <Text style={styles.capabilityText}>Thinking</Text>
      </View>}
    </View>
  );
};

/**
 * The ONE description string a card shows: the model's description plus any
 * recommended highlight line, deduped (a curated entry whose description IS its
 * highlight must not print twice) and joined. Rendered identically on every card
 * in the common muted description slot — no special-case colour or position.
 */
function cardDescription(description?: string, highlightText?: string): string | undefined {
  const parts = [description, highlightText].filter((v): v is string => !!v);
  const unique = parts.filter((v, i) => parts.indexOf(v) === i);
  return unique.length ? unique.join(' ') : undefined;
}

// ── Standard (non-compact) header ──

interface StandardModelCardContentProps {
  model: {
    name: string;
    author: string;
    description?: string;
  };
  credibility?: ModelCredibility;
  credibilityInfo: CredibilityInfo | null;
  isActive?: boolean;
  recommended?: RecommendedConfig;
  /** Model can run on the GPU/NPU (LiteRT or Q4_0/Q8_0 GGUF) → show the badge. */
  supportsAcceleration?: boolean;
}

export const StandardModelCardContent: React.FC<StandardModelCardContentProps> = ({
  model,
  credibility,
  credibilityInfo,
  isActive,
  recommended,
  supportsAcceleration,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const description = cardDescription(model.description, recommended?.highlightText);

  return (
    <>
      <Text style={styles.name}>{model.name}</Text>
      <View style={styles.authorRow}>
        {model.author && model.author !== 'Unknown' && <View style={styles.authorTag}>
          <Text style={styles.authorTagText}>{model.author}</Text>
        </View>}
        {credibility?.source === 'offgrid' && <MadeByOffGrid />}
        {credibilityInfo && (credibility?.source === 'official' || credibility?.source === 'verified-quantizer') && (
          <MaterialIcon name="verified" size={14} color={colors.textMuted} accessibilityLabel={credibilityInfo.label} />
        )}
        {credibilityInfo && credibility?.source === 'lmstudio' && (
          <View style={[styles.credibilityBadge, { backgroundColor: `${credibilityInfo.color}25` }]}>
            {credibility?.source === 'lmstudio' && (
              <Text style={[styles.credibilityIcon, { color: credibilityInfo.color }]}>★</Text>
            )}
            <Text style={[styles.credibilityText, { color: credibilityInfo.color }]}>
              {credibilityInfo.label}
            </Text>
          </View>
        )}
        {isActive && (
          <View style={styles.activeBadge}>
            <Text style={styles.activeBadgeText}>In use</Text>
          </View>
        )}
        {recommended && <MaterialIcon name="whatshot" size={14} color={colors.trending} accessibilityLabel="Recommended" />}
        {/* GPU/NPU capability badge — a LiteRT or Q4_0/Q8_0 quant this device can accelerate. */}
        {supportsAcceleration && (
          <View style={styles.accelBadge} testID="npu-gpu-badge">
            <Text style={styles.accelBadgeText}>NPU/GPU</Text>
          </View>
        )}
      </View>
      {!!description && (
        <Text style={styles.description} numberOfLines={2}>
          {description}
        </Text>
      )}
    </>
  );
};

// ── Info badges row (size, quant, vision, compatibility) ──

interface ModelInfoBadgesProps {
  fileSize: number;
  sizeRange: { min: number; max: number; count: number } | null;
  quantInfo: { quality: string; recommended: boolean } | null;
  quantization: string | undefined;
  isVisionModel: boolean;
  needsRepair: boolean;
  isRepairingVision?: boolean;
  isCompatible: boolean;
  incompatibleReason: string | undefined;
}

export const ModelInfoBadges: React.FC<ModelInfoBadgesProps> = ({
  fileSize,
  sizeRange,
  quantInfo,
  quantization,
  isVisionModel,
  needsRepair,
  isRepairingVision = false,
  isCompatible,
  incompatibleReason,
}) => {
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.infoRow}>
      {fileSize > 0 && (
        <View style={styles.infoBadge}>
          <Text style={styles.infoText}>{formatFileSize(fileSize)}</Text>
        </View>
      )}
      {sizeRange && (
        <View style={[styles.infoBadge, styles.sizeBadge]}>
          <Text style={styles.infoText}>
            {sizeRange.min === sizeRange.max
              ? formatFileSize(sizeRange.min)
              : `${formatFileSize(sizeRange.min)} - ${formatFileSize(sizeRange.max)}`}
          </Text>
        </View>
      )}
      {sizeRange && (
        <View style={styles.infoBadge}>
          <Text style={styles.infoText}>
            {sizeRange.count} {sizeRange.count === 1 ? 'file' : 'files'}
          </Text>
        </View>
      )}
      {/* Label chip renders for any non-empty quantization string — llama quants
          (Q4_K_M etc.) get the green "recommended" highlight via quantInfo, and
          non-table values (e.g. "LiteRT" for the curated LiteRT entries) still
          render as a plain label instead of disappearing. */}
      {!!quantization && (
        <View style={[styles.infoBadge, quantInfo?.recommended && styles.recommendedBadge]}>
          <Text style={[styles.infoText, quantInfo?.recommended && styles.recommendedText]}>
            {quantization}
          </Text>
        </View>
      )}
      {/* Quality chip stays gated on quantInfo so we don't render a phantom
          second chip for non-llama quant strings. */}
      {quantInfo && (
        <View style={styles.infoBadge}>
          <Text style={styles.infoText}>{quantInfo.quality}</Text>
        </View>
      )}
      {isVisionModel && !needsRepair && (
        <View style={styles.visionBadge}>
          <Text style={styles.visionText}>Vision</Text>
        </View>
      )}
      {isVisionModel && needsRepair && (
        <View style={styles.warningBadge}>
          <Text style={styles.warningText}>{isRepairingVision ? 'Repairing...' : 'Needs repair'}</Text>
        </View>
      )}
      {!isCompatible && (
        <View style={styles.warningBadge}>
          <Text style={styles.warningText}>{incompatibleReason ?? 'Too large'}</Text>
        </View>
      )}
    </View>
  );
};

// ── Action icon buttons (download / select / delete) ──

interface ModelCardActionsProps {
  /** Names the icon buttons for screen readers ("Download <name>"). */
  modelName?: string;
  isDownloaded: boolean | undefined;
  isDownloading: boolean | undefined;
  isQueued?: boolean;
  isPaused?: boolean;
  isActive: boolean | undefined;
  isCompatible: boolean;
  incompatibleReason: string | undefined;
  testID: string | undefined;
  onDownload: (() => void) | undefined;
  onSelect: (() => void) | undefined;
  onDelete: (() => void) | undefined;
  onRepairVision: (() => void) | undefined;
  isRepairingVision?: boolean;
  onCancel: (() => void) | undefined;
  onPause?: () => void;
  onResume?: () => void;
}

// Action icons sit side by side (Resume beside Cancel), so the touch area grows only up and down: a sideways
// slop spilled onto the neighbour, and the button drawn later (Cancel) took taps aimed at Resume.
const HIT_SLOP = { top: 10, bottom: 10, left: 0, right: 0 };

function ActionButton({ icon, color, haptic, onPress, disabled, testID, accessibilityLabel, styles }: {
  icon: string; color: string; haptic: string; onPress: () => void;
  disabled?: boolean; testID?: string; accessibilityLabel?: string; styles: ReturnType<typeof createStyles>;
}) {
  return (
    <TouchableOpacity
      style={styles.iconButton}
      onPress={() => { triggerHaptic(haptic as any); onPress(); }}
      disabled={disabled}
      hitSlop={HIT_SLOP}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <Icon name={icon} size={16} color={color} />
    </TouchableOpacity>
  );
}

function DownloadedActions({ modelName, isActive, testID, colors, styles, onSelect, onDelete, onRepairVision, isRepairingVision }: Readonly<{
  modelName?: string; isActive?: boolean; testID?: string; colors: ThemeColors; styles: any;
  onSelect?: () => void; onDelete?: () => void; onRepairVision?: () => void; isRepairingVision?: boolean;
}>) {
  const tid = (s: string) => testID ? `${testID}-${s}` : undefined;
  // Already on this phone is a phone icon: a tick beside the verified mark read as two checks on one row (screen
  // review). Emerald stays for "In use" (one accent), said in the same place at the row's end (hand test 76).
  if (!onSelect && !onDelete && !onRepairVision) {
    return isActive
      ? <Text style={styles.denseInUse} testID="model-in-use">In use</Text>
      : <Icon name="smartphone" size={16} color={colors.textMuted} testID={tid('downloaded')} accessibilityLabel="On this phone" />;
  }
  return (
    <>
      {isRepairingVision ? (
        <View style={styles.iconButton} testID={tid('repairing-vision')}>
          <LoadingDots color={colors.warning} />
        </View>
      ) : (
        onRepairVision && <ActionButton icon="tool" color={colors.warning} haptic="impactLight" onPress={onRepairVision} testID={tid('repair-vision')} accessibilityLabel={modelName ? `Repair image support for ${modelName}` : 'Repair image support'} styles={styles} />
      )}
      {/* A radio: the model in use shows a check; any other shows an empty circle that picks it. */}
      {/* "In use" in words, as every other Models row says it (hand tests 76, 93); not a second mark. */}
      {isActive && onSelect && <Text style={styles.denseInUse} testID={tid('in-use')}>In use</Text>}
      {!isActive && onSelect && <ActionButton icon="circle" color={colors.textMuted} haptic="selection" onPress={onSelect} testID={tid('select')} accessibilityLabel={modelName ? `Use ${modelName}` : 'Use this model'} styles={styles} />}
      {onDelete && <ActionButton icon="trash-2" color={colors.textMuted} haptic="notificationWarning" onPress={onDelete} testID={tid('delete') ?? 'delete-model-button'} accessibilityLabel={modelName ? `Delete ${modelName}` : 'Delete model'} styles={styles} />}
    </>
  );
}

export const ModelCardActions: React.FC<ModelCardActionsProps> = ({
  modelName, isDownloaded, isDownloading, isQueued, isPaused, isActive, isCompatible,
  testID, onDownload, onSelect, onDelete, onRepairVision, isRepairingVision, onCancel, onPause, onResume,
}) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const tid = (suffix: string) => testID ? `${testID}-${suffix}` : undefined;

  if (isDownloading || isQueued || isPaused) {
    return <>
      {isPaused && onResume && <ActionButton icon="play" color={colors.textSecondary} haptic="impactLight" onPress={onResume} testID={tid('resume')} accessibilityLabel="Resume download" styles={styles} />}
      {isDownloading && onPause && <ActionButton icon="pause" color={colors.textSecondary} haptic="impactLight" onPress={onPause} testID={tid('pause')} accessibilityLabel="Pause download" styles={styles} />}
      {onCancel && <ActionButton icon="x" color={colors.textMuted} haptic="notificationWarning" onPress={onCancel} testID={tid('cancel')} accessibilityLabel="Cancel download" styles={styles} />}
    </>;
  }
  if (!isDownloaded && onDownload) {
    return <ActionButton icon="download" color={colors.textSecondary} haptic="impactLight" onPress={onDownload} disabled={!isCompatible} testID={tid('download')} accessibilityLabel={modelName ? `Download ${modelName}` : 'Download model'} styles={styles} />;
  }
  if (isDownloaded) {
    return <DownloadedActions modelName={modelName} isActive={isActive} testID={testID} colors={colors} styles={styles} onSelect={onSelect} onDelete={onDelete} onRepairVision={onRepairVision} isRepairingVision={isRepairingVision} />;
  }
  return null;
};
