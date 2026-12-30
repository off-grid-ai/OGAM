import React from 'react';
import { View, Text } from 'react-native';
import { TouchableOpacity } from '../../Touchable';
import Animated, { FadeIn } from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Feather';
import { Message } from '../../../types';
import { useAccordionExpanded } from '../../../stores';
import { useTheme } from '../../../theme';
import { toolDisplayName } from '../../../services/tools/toolDisplayName';
import { deviceWord, engineFallbackSentence } from '@ogai/react-native';

interface GenerationMetaProps {
  messageId: string;
  generationMeta: NonNullable<Message['generationMeta']>;
  styles: any;
  colors: ReturnType<typeof useTheme>['colors'];
}

type MetaItem = { key: string; label: string; maxLines?: number };

function formatOptionalMeta(meta: NonNullable<Message['generationMeta']>, tps: number | null | undefined): MetaItem[] {
  const m = meta;
  const contextLabel = m.contextPromptTokens
    ? m.contextWindowTokens
      ? `${m.contextEstimate ? '~' : ''}${Math.round((m.contextPromptTokens / m.contextWindowTokens) * 100)}% of its memory used`
      : `${m.contextEstimate ? '~' : ''}${m.contextPromptTokens} tokens of memory used`
    : undefined;
  const entries: Array<[string, string | undefined, number?]> = [
    ['context', contextLabel],
    ['model', m.modelName, 1],
    ['load', m.modelLoadTimeSeconds != null && m.modelLoadTimeSeconds > 0 ? `loaded in ${m.modelLoadTimeSeconds.toFixed(1)}s` : undefined],
    ['prefill', m.prefillTokensPerSecond != null && m.prefillTokensPerSecond > 0 ? `read your message at ${m.prefillTokensPerSecond.toFixed(0)} tokens a second` : undefined],
    ['tps', tps != null && tps > 0 ? `wrote ${tps.toFixed(1)} tokens a second` : undefined],
    ['ttft', m.timeToFirstToken != null && m.timeToFirstToken > 0 ? `first word in ${m.timeToFirstToken.toFixed(2)}s` : undefined],
    ['tokens', m.tokenCount != null && m.tokenCount > 0 ? `${m.tokenCount} tokens long` : undefined],
    ['steps', m.steps == null ? undefined : `${m.steps} steps`],
    ['cfg', m.guidanceScale == null ? undefined : `cfg ${m.guidanceScale}`],
    ['res', m.resolution],
    ['frames', m.frames == null ? undefined : `${m.frames} frames`],
    ['fps', m.fps == null ? undefined : `${m.fps} fps`],
    ['seed', m.seed == null ? undefined : `seed ${m.seed}`],
  ];
  return entries
    .filter((e): e is [string, string, number?] => e[1] != null)
    .map(([key, label, maxLines]) => ({ key, label, maxLines }));
}

const parenthesised = (text: string) => ` (${text})`;
/** The line reads as a sentence: it starts with a capital (hand test 71). */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const RUNTIME_NAMES: Record<string, string> = { mnn: 'MNN', coreml: 'Core ML', qnn: 'QNN' };

/**
 * Where it ran, in words: "ran on the GPU (Metal)", not "Metal (99L)" (hand test 69). The OGAI-E record wins when
 * the reply has one: it never claims a chip the engine did not report (MNN on OpenCL can drop to the CPU silently).
 */
function whereItRan(meta: NonNullable<Message['generationMeta']>): string | undefined {
  const ran = meta.engine;
  if (ran?.device === 'unknown') {
    const engine = RUNTIME_NAMES[ran.runtime] ?? ran.runtime;
    // Core ML never says which chip it used, only which it was asked for (when that load did not move).
    return ran.runtime === 'coreml' && !ran.fallback_from.length
      ? `ran with ${engine}, asked for the ${deviceWord(ran.planned.device)}`
      : `ran with ${engine}, chip not reported`;
  }
  const onGpu = ran ? deviceWord(ran.device) === 'GPU' : meta.gpu ?? Boolean(meta.gpuBackend);
  // LiteRT only says "GPU", which the sentence says already.
  const detail = onGpu && meta.gpuBackend && meta.gpuBackend !== 'GPU' ? parenthesised(meta.gpuBackend) : '';
  if (ran) {
    // A GPU or NPU hands the processor each step its driver can't build; under half a percent is not worth a word.
    const processor = deviceWord(ran.device) === 'CPU' ? 0 : Math.round((ran.processor_share ?? 0) * 100);
    const shared = processor > 0 ? `, with ${processor}% of the work on the CPU` : '';
    return `ran on the ${deviceWord(ran.device)}${detail}${shared}`;
  }
  if (meta.gpu === undefined && !meta.gpuBackend) return undefined;
  // A LiteRT reply saved before its chip was recorded: `gpu` only means "not the CPU".
  if (meta.gpuBackend === 'NPU') return 'ran on the NPU';
  return `ran on the ${onGpu ? 'GPU' : 'CPU'}${detail}`;
}

function buildMetaItems(
  meta: NonNullable<Message['generationMeta']>,
  tps: number | null | undefined,
): MetaItem[] {
  const where = whereItRan(meta);
  // A reply that ran somewhere other than planned says so (OGAI-E: no silent fallback).
  const moved = meta.engine?.fallback_from[0];
  // The engine's own reason when it gave one; the generic "did not take the work" adds nothing to "did not take it".
  const why = moved?.reason && !moved.reason.includes('did not take the work') ? engineFallbackSentence(moved.reason) : '';
  const whySuffix = why ? `: ${why}` : '';
  const fallback = moved ? `planned for the ${deviceWord(moved.device)}, which did not take it${whySuffix}` : undefined;
  return [
    ...(where ? [{ key: 'backend', label: where }] : []),
    ...(fallback ? [{ key: 'fallback', label: fallback }] : []),
    ...formatOptionalMeta(meta, tps),
  ];
}

export function GenerationMeta({ messageId, generationMeta, styles, colors }: Readonly<GenerationMetaProps>) {
  const [expanded, toggle] = useAccordionExpanded(`generation-meta:${messageId}`);
  const rawTps = generationMeta.decodeTokensPerSecond ?? generationMeta.tokensPerSecond;
  const tps = rawTps && rawTps > 0 ? rawTps : undefined;
  const items = buildMetaItems(generationMeta, tps);

  return (
    <Animated.View entering={FadeIn.duration(250)} style={styles.generationMetaContainer}>
      <View style={[styles.toolRow, styles.messageFooterRow]}>
        <TouchableOpacity
          testID="generation-details-toggle"
          accessibilityRole="button"
          accessibilityLabel="Generation details"
          accessibilityState={{ expanded }}
          style={[styles.toolStatusRow, styles.messageFooterHeader]}
          onPress={toggle}
          activeOpacity={0.6}
        >
          <Icon name="activity" size={13} color={colors.textMuted} />
          <Text style={[styles.toolStatusText, styles.toolStatusTextCompact]}>Generation details</Text>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={12} color={colors.textMuted} />
        </TouchableOpacity>
        {expanded && (
          <View style={styles.toolDetailContainer}>
            <View testID="generation-meta" style={styles.generationMetaRow}>
              {items.map((item, index) => (
                <React.Fragment key={item.key}>
                  {index > 0 && <Text style={styles.generationMetaSep}>·</Text>}
                  <Text style={styles.generationMetaText} numberOfLines={item.maxLines}>
                    {item.label}
                  </Text>
                </React.Fragment>
              ))}
            </View>
          </View>
        )}
      </View>
    </Animated.View>
  );
}

const turnDetailsKey = (messageId: string) => `turn-details:${messageId}`;

/**
 * Details in the time row: an icon with an accessible name, so the whole meta stays one line
 * (screen review: no words under every reply). Its panel is TurnDetails below.
 */
export function TurnDetailsToggle({ messageId, styles, colors }: Readonly<{ messageId: string; styles: any; colors: ReturnType<typeof useTheme>['colors'] }>) {
  const [expanded, toggle] = useAccordionExpanded(turnDetailsKey(messageId));
  return (
    <TouchableOpacity
      testID="generation-details-toggle"
      accessibilityRole="button"
      accessibilityLabel="Details"
      accessibilityState={{ expanded }}
      style={styles.detailsToggle}
      onPress={toggle}
      activeOpacity={0.6}
    >
      <Icon name="info" size={14} color={expanded ? colors.text : colors.textMuted} />
    </TouchableOpacity>
  );
}

/** What the time row's "Details" opens, on a quiet surface: how the reply was made, then the tools it was offered. */
export function TurnDetails({ messageId, generationMeta, toolNames, styles }: Readonly<{
  messageId: string;
  generationMeta?: Message['generationMeta'];
  toolNames?: string[];
  styles: any;
}>) {
  const [expanded] = useAccordionExpanded(turnDetailsKey(messageId));
  if (!expanded) return null;
  const rawTps = generationMeta?.decodeTokensPerSecond ?? generationMeta?.tokensPerSecond;
  const items = generationMeta ? buildMetaItems(generationMeta, rawTps && rawTps > 0 ? rawTps : undefined) : [];
  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.turnDetails}>
      {items.length > 0 && (
        <Text testID="generation-meta" style={styles.turnDetailsText}>
          {sentence(items.map(item => item.label).join(' · '))}
        </Text>
      )}
      {toolNames?.length ? (
        <Text testID="tools-sent-list" style={styles.turnDetailsText}>
          {`Tools it had for this reply: ${toolNames.map(toolDisplayName).join(', ')}`}
        </Text>
      ) : null}
    </Animated.View>
  );
}
