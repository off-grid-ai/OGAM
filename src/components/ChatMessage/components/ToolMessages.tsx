/**
 * The tool-call surfaces of a chat message: what the model asked a tool to do, what came back, and
 * the routed-tools row above a reply.
 *
 * Extracted from ChatMessage, which had grown past the 500-line cap with these living inside it. They
 * are their own subject - a tool result is not a message bubble - and nothing here is shared with the
 * bubble beyond the styles object.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { TouchableOpacity } from '../../Touchable';
import Icon from 'react-native-vector-icons/Feather';
import { visibleToolText } from '@offgrid/failures';
import { parseSearchBlock } from '@offgrid/rag/documents';
import { useTheme } from '../../../theme';
import { useAccordionExpanded, useAccordionStore } from '../../../stores';
import { SLOTS, useSlot } from '../../../bootstrap/slotRegistry';
import { CustomAlert, type AlertState } from '../../CustomAlert';
import { MarkdownText } from '../../MarkdownText';
import { ToolsSentCollapsible } from './ToolsSentCollapsible';
import type { createStyles } from '../styles';
import type { Message } from '../../../types';

function getToolIcon(toolName?: string): string {
  switch (toolName) {
    case 'web_search':
    case 'web_use':
      return 'globe';
    case 'computer_use':
      return 'monitor';
    case 'calculator':
      return 'hash';
    case 'get_current_datetime':
      return 'clock';
    case 'get_device_info':
      return 'smartphone';
    case 'model_fallback':
      return 'shuffle';
    case 'generate_image':
      return 'image';
    case 'generate_video':
      return 'video';
    case 'make_film':
      return 'film';
    default:
      return 'tool';
  }
}

function getToolLabel(toolName?: string, content?: string, failed = false): string {
  switch (toolName) {
    case 'web_search': {
      if (failed) return "Couldn't search the web";
      const queryMatch = content
        ? /^No results found for "([^"]+)"/.exec(content)
        : null;
      if (queryMatch) return `Searched the web for "${queryMatch[1]}": nothing found`;
      return 'Searched the web';
    }
    case 'search_knowledge_base': {
      const passages = content ? parseSearchBlock(content) : [];
      if (!passages.length) return 'Searched your documents: nothing matched';
      const documents = new Set(passages.map(passage => passage.document)).size;
      return `Found ${passages.length} passage${passages.length === 1 ? '' : 's'} in ${documents} document${documents === 1 ? '' : 's'}`;
    }
    case 'calculator':
      return content || 'Calculated';
    case 'get_current_datetime':
      return 'Retrieved date/time';
    case 'get_device_info':
      return 'Retrieved device info';
    case 'web_use':
    case 'computer_use':
      return 'Worked on your task';
    case 'read_url':
    case 'web_fetch':
    case 'read_wiki_contents':
      return failed ? "Couldn't read the page" : 'Read the page';
    case 'list_folder':
    case 'find_files':
    case 'search_text':
    case 'read_file':
      return 'Read your files';
    case 'write_file':
      return content?.startsWith('Saved ') ? 'Saved the file' : 'File not changed';
    case 'model_fallback':
      return 'Model changed';
    case 'generate_image':
      return 'Generated image';
    case 'generate_video':
      return 'Video requested';
    case 'make_film':
      return 'Film started';
    default:
      // A tool this list does not know (an MCP server's own, e.g. ask_wiki_question) reads as plain
      // words, never its raw name; the name stays in the step's details.
      return 'Looked that up';
  }
}

/**
 * What a tool is doing while it runs, in plain words (callers add the trailing ellipsis). A tool this
 * list does not know reads as "Looking that up", never its raw name (which is developer detail).
 */
function getRunningLabel(toolName?: string): string {
  switch (toolName) {
    case 'web_search':
      return 'Searching the web';
    case 'read_url':
    case 'web_fetch':
    case 'read_wiki_contents':
      return 'Reading the page';
    case 'search_knowledge_base':
      return 'Searching your documents';
    case 'send_email':
    case 'draft_email':
      return 'Writing the email';
    case 'list_folder':
    case 'find_files':
    case 'search_text':
    case 'read_file':
      return 'Reading your files';
    case 'write_file':
      return 'Saving the file';
    case 'calculator':
      return 'Calculating';
    case 'get_current_datetime':
      return 'Checking the time';
    case 'get_device_info':
      return 'Checking this phone';
    case 'web_use':
    case 'computer_use':
      return 'Working on your task';
    case 'generate_image':
      return 'Making the picture';
    case 'generate_video':
    case 'make_film':
      return 'Making the video';
    default:
      return 'Looking that up';
  }
}

type SearchHit = { title?: unknown; url?: unknown; excerpts?: unknown; snippet?: unknown; description?: unknown };

/**
 * A tool result as a person reads it. A search result some tools return as JSON (results with a
 * title, a link and excerpts) becomes a short list of sources; other JSON is laid out with its
 * line breaks; plain text is shown as it came.
 */
export function readableToolResult(content: string): string {
  const trimmed = content.trim();
  // Task launch notes are written for the model ("… Do not call web_use again"): show the outcome.
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return visibleToolText(content);
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    // The model gets a result cut to fit its context, which is no longer valid JSON. Its sources
    // are still there: read each title and link in order.
    return sourcesFromCutJson(trimmed) ?? content;
  }
  const hits = Array.isArray(data) ? data : (data as { results?: unknown }).results;
  if (Array.isArray(hits) && hits.length > 0 && hits.every(hit => hit && typeof hit === 'object')) {
    return (hits as SearchHit[])
      .slice(0, 5)
      .map((hit, i) => {
        const title = typeof hit.title === 'string' && hit.title ? hit.title : 'Source';
        const heading = typeof hit.url === 'string' ? `[${title}](${hit.url})` : title;
        const raw = Array.isArray(hit.excerpts) ? hit.excerpts[0] : hit.snippet ?? hit.description;
        const excerpt = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
        return `${i + 1}. ${heading}${excerpt ? `\n   ${excerpt}${excerpt.length === 180 ? '…' : ''}` : ''}`;
      })
      .join('\n\n');
  }
  return JSON.stringify(data, null, 2);
}

function sourcesFromCutJson(text: string): string | null {
  const field = (name: string) =>
    [...text.matchAll(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g'))].map(match => {
      try {
        return JSON.parse(`"${match[1]}"`) as string;
      } catch {
        return match[1];
      }
    });
  const urls = field('url');
  if (urls.length === 0) return null;
  const titles = field('title');
  return urls
    .slice(0, 5)
    .map((url, i) => `${i + 1}. [${titles[i] || 'Source'}](${url})`)
    .join('\n');
}

function isTaskToolName(toolName?: string): boolean {
  return (
    toolName === 'web_use' ||
    toolName === 'computer_use'
  );
}

type ToolResultBubbleProps = {
  /** Stable identity for persisting expanded state across the streaming→finalized
   *  remount (not the message id, which changes on finalize). */
  stableKey: string;
  toolIcon: string;
  toolLabel: string;
  toolName: string;
  durationLabel: string;
  content: string;
  hasDetails: boolean;
  /** A call still in flight reads in the accent colour; a finished one is muted. */
  active?: boolean;
  /** Open a live task once. A user collapse writes an explicit false and is final. */
  openByDefault?: boolean;
  /**
   * What this row IS, named by whoever renders it. The layout is shared; the identity is not - a
   * call the model asked for and the result that came back are different facts, and a surface that
   * cannot tell them apart cannot assert on either.
   */
  rowTestID?: string;
  labelTestID?: string;
  /** This row is the head of a call/result pair, so it sits close to the row that answers it. */
  paired?: boolean;
  styles: ReturnType<typeof createStyles>;
  colors: any;
  detail?: React.ReactNode;
};

const ToolResultBubbleInner: React.FC<ToolResultBubbleProps> = ({
  stableKey,
  toolIcon,
  toolLabel,
  toolName,
  durationLabel,
  content,
  hasDetails,
  active = false,
  openByDefault = false,
  rowTestID = 'tool-message',
  labelTestID,
  paired = false,
  styles,
  colors,
  detail,
}) => {
  const accordionKey = `tool-result:${stableKey}`;
  const [expanded, toggle] = useAccordionExpanded(accordionKey);
  const hasUserChoice = useAccordionStore(state =>
    Object.prototype.hasOwnProperty.call(state.expanded, accordionKey),
  );
  React.useEffect(() => {
    if (openByDefault && !hasUserChoice) {
      useAccordionStore.getState().setExpanded(accordionKey, true);
    }
  }, [accordionKey, hasUserChoice, openByDefault]);
  const tone = active ? colors.primary : colors.textMuted;
  return (
    <View
      testID={rowTestID}
      style={paired ? styles.toolRowPaired : styles.toolRow}
    >
      <TouchableOpacity
        style={styles.toolStatusRow}
        onPress={hasDetails ? toggle : undefined}
        activeOpacity={hasDetails ? 0.6 : 1}
        disabled={!hasDetails}
        testID={`tool-result-accordion-${toolName || 'unknown'}`}
      >
        <Icon name={toolIcon} size={13} color={tone} style={styles.toolStatusIcon} />
        <Text
          style={[styles.toolStatusText, styles.toolStatusTextCompact, { color: tone }]}
          numberOfLines={expanded ? undefined : 2}
          testID={labelTestID ?? `tool-result-label-${toolName || 'unknown'}`}
        >
          {toolLabel}
          {durationLabel}
        </Text>
        {hasDetails && (
          <Icon
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={12}
            color={colors.textMuted}
          />
        )}
      </TouchableOpacity>
      {expanded && hasDetails && (
        <View style={styles.toolDetailContainer}>
          {detail ?? <MarkdownText dimmed>{readableToolResult(content)}</MarkdownText>}
        </View>
      )}
    </View>
  );
};

/**
 * Memoized so token churn on a streaming sibling (which re-renders the chat subtree
 * every token) does not re-render this row and reset its TouchableOpacity press target
 * mid-gesture — the tap-during-streaming drop in bug #37. Props are stable for a
 * finalized tool-result message; the expanded flag lives in accordionStore so a real
 * toggle still re-renders it.
 */
const ToolResultBubble = React.memo(ToolResultBubbleInner);

/** Renders the routed-tools collapsible for a finished assistant message, or nothing. */
export const RoutedToolsRow: React.FC<{
  message: Message;
  isUser: boolean;
  isStreaming?: boolean;
  styles: any;
  colors: any;
}> = ({ message, isUser, isStreaming, styles, colors }) => {
  const names = message.generationMeta?.routedToolNames;
  if (isUser || isStreaming || !names?.length) return null;
  // This row only renders on a finalized assistant message (isStreaming is false),
  // so message.id is already the real, stable id here.
  return (
    <ToolsSentCollapsible
      names={names}
      stableKey={message.id}
      styles={styles}
      colors={colors}
    />
  );
};

export const ToolResultMessage: React.FC<{
  message: Message;
  styles: any;
  colors: any;
}> = ({ message, styles, colors }) => {
  const TaskToolDetail = useSlot(SLOTS.taskToolDetail);
  const toolIcon = getToolIcon(message.toolName);
  const toolLabel = getToolLabel(message.toolName, message.content, Boolean(message.toolError));
  const durationLabel =
    message.generationTimeMs == null ? '' : ` (${message.generationTimeMs}ms)`;
  const isTaskTool = isTaskToolName(message.toolName);
  const taskDetail =
    isTaskTool && TaskToolDetail ? <TaskToolDetail message={message} /> : null;
  const hasDetails = isTaskTool
    ? Boolean(TaskToolDetail)
    : !!(
        message.content &&
        message.content.length > 0 &&
        !message.content.startsWith('No results')
      );
  // Prefer toolCallId (carried on every tool-result message and stable across the
  // streaming→finalized remount); fall back to the message id.
  const stableKey = message.toolCallId || message.id;
  // A tool result is its own message, so it carries the assistant column itself. Without this it sat
  // in a different column from the requested call it answers - one inset from the screen, the other
  // inset inside the 85% reply column - and a reader saw two indents instead of one list.
  return (
    <View style={styles.toolMessageRow}>
      <View style={styles.toolCallReplyContent}>
        <ToolResultBubble
          stableKey={stableKey}
          toolIcon={toolIcon}
          toolLabel={toolLabel}
          toolName={message.toolName || 'unknown'}
          durationLabel={durationLabel}
          content={message.toolError ?? message.content}
          hasDetails={hasDetails}
          styles={styles}
          colors={colors}
          detail={taskDetail}
        />
      </View>
    </View>
  );
};

/** The web search a turn ended without: its last one, when that failed. The answer may not say so, so its row does. */
export function failedSearch(message: Message): number | undefined {
  const last = (message.toolArtifacts ?? []).map(artifact => artifact.name).lastIndexOf('web_search');
  return message.toolArtifacts?.[last]?.status === 'failed' ? last : undefined;
}

export const SyncedToolArtifacts: React.FC<{
  message: Message;
  indexes?: readonly number[];
  styles: ReturnType<typeof createStyles>;
  colors: ReturnType<typeof useTheme>['colors'];
}> = ({ message, indexes, styles, colors }) => {
  const TaskToolDetail = useSlot(SLOTS.taskToolDetail);
  return (
    <>
      {message.toolArtifacts?.map((artifact, index) => {
        if (indexes && !indexes.includes(index)) return null;
        const running = artifact.status === 'running';
        const isTaskTool = isTaskToolName(artifact.name);
        const taskDetail =
          isTaskTool && TaskToolDetail ? (
            <TaskToolDetail
              message={{
                toolName: artifact.name,
                toolCallId: artifact.id,
                content: artifact.result,
              }}
            />
          ) : null;
        return (
          <ToolResultBubble
            key={`${artifact.name}:${index}`}
            stableKey={`${message.uuid ?? message.id}:${artifact.name}:${index}`}
            toolIcon={getToolIcon(artifact.name)}
            toolLabel={
              running
                ? `${getRunningLabel(artifact.name)}…`
                : getToolLabel(artifact.name, artifact.result, artifact.status === 'failed')
            }
            toolName={artifact.name}
            durationLabel=""
            content={artifact.error ?? artifact.result}
            hasDetails={
              isTaskTool
                ? Boolean(TaskToolDetail)
                : !running && artifact.result.length > 0
            }
            active={running}
            openByDefault={running && isTaskTool}
            styles={styles}
            colors={colors}
            detail={taskDetail}
          />
        );
      })}
    </>
  );
};

/**
 * The calls an assistant turn asked for, one row each.
 *
 * Each call is its own row through the shared component rather than N rows crammed into a single
 * container. Grouping them was what made four or five calls arrive as one dense block at 2px apart
 * while every finished result sat 16px from its neighbour - the same tool, two rhythms, in one
 * transcript.
 */
type ToolCallRow = {
  key: string;
  stableKey: string;
  name: string;
  icon: string;
  label: string;
};

/** The arguments the model sent, read as a human phrase. JSON when it parses, raw when it does not. */
function toolArgumentsLabel(args: string | undefined): string {
  let preview: string | undefined;
  try {
    preview = Object.values(JSON.parse(args as string)).join(', ');
  } catch {
    preview = args;
  }
  return preview ? `: ${preview}` : '';
}

/**
 * The rows one assistant turn's tool calls draw, built ONCE per turn.
 *
 * Every call's `arguments` is a JSON string, and it used to be JSON.parse'd inside the map - so a
 * turn with four calls re-parsed four JSON documents on every render of that row, and a chat-wide
 * re-render re-parsed them for every tool turn in the transcript. The calls array is part of the
 * durable message, so keying on the message (and re-checking the array) parses when the domain
 * projection changes and never per render.
 */
const toolCallRowsByMessage = new WeakMap<
  Message,
  { calls: NonNullable<Message['toolCalls']>; rows: readonly ToolCallRow[] }
>();

const NO_TOOL_CALL_ROWS: readonly ToolCallRow[] = [];

function toolCallRows(message: Message): readonly ToolCallRow[] {
  const calls = message.toolCalls;
  if (!calls?.length) return NO_TOOL_CALL_ROWS;
  const cached = toolCallRowsByMessage.get(message);
  if (cached?.calls === calls) return cached.rows;
  const messageKey = message.uuid ?? message.id;
  const rows = calls.map((call, index) => {
    const callKey = `${call.id || index}`;
    return {
      key: callKey,
      stableKey: `${messageKey}:call:${callKey}`,
      name: call.name,
      icon: getToolIcon(call.name),
      label: `${getRunningLabel(call.name)}${toolArgumentsLabel(call.arguments)}…`,
    };
  });
  toolCallRowsByMessage.set(message, { calls, rows });
  return rows;
}

export const ToolCallMessage: React.FC<{
  message: Message;
  styles: any;
  colors: any;
}> = ({ message, styles, colors }) => {
  const TaskToolDetail = useSlot(SLOTS.taskToolDetail);
  return (
    <View testID="tool-call-message">
      {toolCallRows(message).map(row => {
        const taskDetail =
          isTaskToolName(row.name) && TaskToolDetail ? (
            <TaskToolDetail
              message={{
                toolName: row.name,
                toolCallId: row.key,
                content: '',
                liveOnly: true,
              }}
            />
          ) : null;
        return (
          <ToolResultBubble
            key={row.key}
            stableKey={row.stableKey}
            toolIcon={row.icon}
            toolLabel={row.label}
            toolName={row.name}
            durationLabel=""
            content=""
            hasDetails={Boolean(taskDetail)}
            active
            openByDefault={isTaskToolName(row.name)}
            paired
            rowTestID="tool-call-row"
            labelTestID={`tool-call-label-${row.name || 'unknown'}`}
            styles={styles}
            colors={colors}
            detail={taskDetail}
          />
        );
      })}
    </View>
  );
};

export const SystemInfoMessage: React.FC<{
  content: string;
  styles: ReturnType<typeof createStyles>;
  alertState: AlertState;
  onCloseAlert: () => void;
}> = ({ content, styles, alertState, onCloseAlert }) => (
  <>
    <View testID="system-info-message" style={styles.systemInfoContainer}>
      {/* A note is shown as plain text, never markdown, so notes saved as "_…_" by older builds
          (or another device) lose the underscores here rather than showing them. */}
      <Text style={styles.systemInfoText}>{content.replace(/^_(.+)_$/s, '$1')}</Text>
    </View>
    <CustomAlert
      visible={alertState.visible}
      title={alertState.title}
      message={alertState.message}
      buttons={alertState.buttons}
      onClose={onCloseAlert}
    />
  </>
);
