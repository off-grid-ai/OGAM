/* eslint-disable max-lines */
/** Tool-calling generation loop. Extracted to keep generationService.ts under the max-lines limit. */
import { llmService } from './llm';
import { contextCompactionService } from './contextCompaction';
import { learnRemoteContextLimit } from './contextWindow';
import type { StreamToken } from './llm';
import { liteRTService } from './litert';
import { useChatStore, useRemoteServerStore, useAppStore } from '../stores';
import { Message } from '../types';
import { getToolsAsOpenAISchema, executeToolCall } from './tools';
import type { ToolCall, ToolResult } from './tools/types';
import {
  normalizeToolResult,
  toolErrorResult,
  toolResultModelContent,
  toolErrorForPerson,
} from './tools/toolResult';
import { modelInputImageUris, modelInputAudioUris } from './modelMedia';
import { getToolExtensions } from './tools/extensions';
import { Platform } from 'react-native';
import { cutOffCalls, isOnlyToolCalls, offeredTools, readToolRequests, sentCalls, ToolRequestReader } from '@ogai/react-native';
import { parseToolCall } from './llmToolGeneration';
import { selectRelevantTools } from './litertToolSelector';
import { isMcpEnabled } from './mcpContextBoost';
import { selectToolsByEmbedding } from './toolEmbeddingRouter';
import { providerRegistry } from './providers';
import { activeContextTokens, activeLiteRTContextTokens, getActiveEngineService, isRemoteTextModelActive, isTinyLocalModelLoaded, summarizeWithActiveEngine } from './engines';
import type { GenerationOptions, CompletionResult } from './providers/types';
import logger from '../utils/logger';
import {
  callsWithinToolBudget,
  estimateTextTokens,
  finalResponseFromToolResults,
  normalizeMaxToolCalls,
  promptBreakdown,
  repeatedToolCallDecision,
  repeatedToolCallFinalAnswerInstruction,
  offeredToolDecision,
  toolArgumentsDecision,
  toolCallKey,
  toolLimitFinalAnswerInstruction,
  toolPromptChars,
  toolResultCharBudget,
} from '@offgrid/models';
import type { ToolCallRecord } from '@offgrid/models';
/** Tool calls for a tiny on-device model. It rarely stops by itself: on a phone, Llama 3.2 1B searched for
 *  over ten minutes on "what is a llama". The setting is a maximum and syncs between devices, so a high one
 *  picked for a large model does not raise this; a lower one still applies. */
const TINY_MODEL_MAX_TOOL_CALLS = 4;
const currentMaxToolSteps = (remote = false): number => {
  const limit = normalizeMaxToolCalls(useAppStore.getState().settings.maxToolCalls);
  return !remote && isTinyLocalModelLoaded() ? Math.min(limit, TINY_MODEL_MAX_TOOL_CALLS) : limit;
};
// On-device: above this many tools, run a fast routing pass to pick the relevant ones
// before generating (small models can't fit many schemas in context). Tunable.
const TOOL_SELECTION_THRESHOLD = 5;
// MCP enabled: how many MCP/ext tools the hybrid router keeps for the prompt.
// Small enough to keep prefill fast, large enough to cover a multi-step request.
const MCP_TOOL_ROUTE_TOPK = 12;
// How many of a message's best matches must be in the chat's tool list for the list to stay as it is.
const STRONGEST_MATCHES = 3;
// LiteRT runs the tool loop natively, but it must use the same product limit as
// the JS loop. One limit means the two engines cannot stop at different counts.
type StreamChunk = string | StreamToken;
interface ToolLoopCallbacks {
  onToolCallStart?: (name: string, args: Record<string, any>) => void;
  onToolCallComplete?: (name: string, result: ToolResult) => void;
  onFirstToken?: () => void;
}
export interface ToolLoopContext {
  conversationId: string;
  messages: Message[];
  enabledToolIds: string[];
  projectId?: string;
  callbacks?: ToolLoopCallbacks;
  isAborted: () => boolean;
  onThinkingDone: () => void;
  onStream?: (data: StreamChunk) => void;
  onStreamReset?: () => void;
  onFinalResponse: (content: string) => void;
  /** Reports the tool names sent to the model this turn (built-in + routed MCP/ext). */
  onToolsRouted?: (names: string[]) => void;
  forceRemote?: boolean;
  assistantEnabled?: boolean;
}

const ASSISTANT_TOOL_NAMES = new Set(['web_use', 'computer_use']);
function normalizeStreamChunk(data: StreamChunk): StreamToken {
  return typeof data === 'string' ? { content: data } : data;
}
function getLastUserQuery(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user' && messages[i].content.trim())
      return messages[i].content.trim();
  return '';
}
const schemaNames = (schemas: readonly any[]): string[] =>
  schemas.map(schema => schema?.function?.name).filter(Boolean);
/**
 * The single defensive seam every tool execution funnels through. A tool that is not switched on is
 * refused here, whatever the model names: a switched-off web search must never go online. A tool that THROWS
 * (e.g. an MCP server that's down or disconnected) must NOT crash the turn; an empty
 * result must NOT be mistaken for success. We normalize EVERY outcome to a typed
 * ToolResult via the toolResult contract, so both the JS loop and the LiteRT native
 * handler behave identically: success/empty/error all become a typed result whose
 * model-facing string (toolResultModelContent) explicitly states failure/empty.
 */
async function executeToolCallSafely(
  tc: ToolCall,
  enabledBuiltInToolIds: readonly string[] = [],
  assistantEnabled = false,
): Promise<ToolResult> {
  if (ASSISTANT_TOOL_NAMES.has(tc.name) && !assistantEnabled) {
    return toolErrorResult(tc, new Error('Assistant is off for this turn.'), Date.now());
  }
  const start = Date.now();
  const exts = getToolExtensions();
  const builtInOn = schemaNames(getToolsAsOpenAISchema(enabledBuiltInToolIds));
  // Every tool that is on, not only the ones routed to the model for this message. An extension knows
  // the names of its switched-off tools too, so what it offers decides, not what it can handle.
  const on = [...builtInOn, ...exts.flatMap(e => schemaNames(e.getOpenAISchemas?.() ?? []))].filter(
    name => assistantEnabled || !ASSISTANT_TOOL_NAMES.has(name),
  );
  const offered = offeredToolDecision(tc.name, on);
  if (offered.action === 'refuse') {
    return { ...toolErrorResult(tc, new Error(offered.message), start), errorCategory: 'not-found' };
  }
  const ext = builtInOn.includes(tc.name) ? undefined : exts.find(e => e.canHandle(tc.name));
  try {
    const raw = ext ? await ext.execute(tc) : await executeToolCall(tc);
    return normalizeToolResult(tc, raw);
  } catch (err) {
    logger.error(
      `[ToolLoop] tool "${tc.name}" threw — surfacing as a typed error result`,
      err,
    );
    return toolErrorResult(tc, err, start);
  }
}

/** What one response's calls have done so far: for repeat detection and argument repairs. */
interface ToolCallGuard {
  records: ToolCallRecord[];
  /** Calls per tool whose arguments failed the schema check. */
  invalidArguments: Map<string, number>;
  /** What the person said no to in this reply: asking again is not a new question. */
  declined: Set<string>;
}

/** One thing a card asks about: the tool and the name it would add, save or remove. */
const askedAbout = (tc: ToolCall): string =>
  `${tc.name}:${String(tc.arguments.name ?? '').trim().toLowerCase()}`;

function newToolCallGuard(): ToolCallGuard {
  return { records: [], invalidArguments: new Map(), declined: new Set() };
}

/** The calls one reply has made, whether LiteRT asked for them as it wrote or the loop ran them after. */
interface TurnCalls {
  guard: ToolCallGuard;
  made: number;
}
const newTurnCalls = (): TurnCalls => ({ guard: newToolCallGuard(), made: 0 });

type ScreenedToolCall =
  | { action: 'run'; key: string }
  | { action: 'note'; content: string }
  | { action: 'stop'; content: string; instruction: string };

/**
 * Check one call before it runs, with the same shared rules as desktop: arguments must match the
 * tool's schema (one repair turn naming the bad field, then tool use ends with an answer), and a
 * call identical to the one just before it is not run again. Converted arguments are written back.
 */
function screenToolCall(
  tc: ToolCall,
  tools: readonly unknown[],
  guard: ToolCallGuard,
): ScreenedToolCall {
  const checked = toolArgumentsDecision({
    name: tc.name,
    args: tc.arguments,
    ...(tc.argumentsError ? { parseError: tc.argumentsError } : {}),
    tools,
    invalidSoFar: guard.invalidArguments.get(tc.name) ?? 0,
  });
  if (checked.action === 'stop') {
    return { action: 'stop', content: checked.message, instruction: checked.instruction };
  }
  if (checked.action === 'repair') {
    guard.invalidArguments.set(tc.name, (guard.invalidArguments.get(tc.name) ?? 0) + 1);
    guard.records.push({ key: toolCallKey(tc.name, tc.arguments), outcome: 'failed' });
    return { action: 'note', content: checked.message };
  }
  tc.arguments = checked.args;
  const key = toolCallKey(tc.name, tc.arguments);
  if (guard.declined.has(askedAbout(tc))) {
    return { action: 'note', content: 'The person already said no to this. Do not ask again: answer them now.' };
  }
  const repeat = repeatedToolCallDecision(guard.records, tc.name, key);
  if (repeat.action === 'stop') {
    return {
      action: 'stop',
      content: 'Not run: tool use has ended because the same call kept repeating.',
      instruction: repeatedToolCallFinalAnswerInstruction(tc.name),
    };
  }
  if (repeat.action === 'skip') {
    guard.records.push({ key, outcome: 'repeated' });
    return { action: 'note', content: repeat.note };
  }
  return { action: 'run', key };
}

function toolNoteMessage(tc: ToolCall, content: string): Message {
  return {
    id: `tool-result-${Date.now()}-${tc.id || tc.name}`,
    role: 'tool',
    content,
    timestamp: Date.now(),
    toolCallId: tc.id,
    toolName: tc.name,
  };
}

async function executeToolCalls(
  ctx: ToolLoopContext,
  input: {
    toolCalls: import('./tools/types').ToolCall[];
    loopMessages: Message[];
    tools: readonly unknown[];
    successfulResults: string[];
    guard: ToolCallGuard;
  },
): Promise<{ executed: number; stopInstruction?: string }> {
  const { toolCalls, loopMessages, tools, successfulResults, guard } = input;
  const chatStore = useChatStore.getState();
  let executed = 0;
  for (const tc of toolCalls) {
    if (ctx.isAborted()) break;
    // Small models often call web_search with empty args — use user's message as fallback
    if (
      tc.name === 'web_search' &&
      (!tc.arguments.query ||
        typeof tc.arguments.query !== 'string' ||
        !tc.arguments.query.trim())
    ) {
      // Gemma sends its searches as `queries`.
      const [firstQuery] = [tc.arguments.queries].flat();
      const fallbackQuery = typeof firstQuery === 'string' && firstQuery.trim() ? firstQuery : getLastUserQuery(loopMessages);
      if (fallbackQuery) {
        tc.arguments = { ...tc.arguments, query: fallbackQuery };
        // The person's question stands in for unreadable arguments, as it always has.
        delete tc.argumentsError;
      }
    }
    const screened = screenToolCall(tc, tools, guard);
    if (screened.action === 'stop') {
      for (const unrun of toolCalls.slice(toolCalls.indexOf(tc))) {
        const note = toolNoteMessage(
          unrun,
          unrun === tc ? screened.content : 'Not run: tool use has ended for this response.',
        );
        loopMessages.push(note);
        chatStore.addMessage(ctx.conversationId, note);
      }
      return { executed, stopInstruction: screened.instruction };
    }
    if (screened.action === 'note') {
      const note = toolNoteMessage(tc, screened.content);
      loopMessages.push(note);
      chatStore.addMessage(ctx.conversationId, note);
      executed += 1;
      continue;
    }
    tc.context = {
      conversationId: ctx.conversationId,
      ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
    };
    ctx.callbacks?.onToolCallStart?.(tc.name, tc.arguments);
    const result = await executeToolCallSafely(tc, ctx.enabledToolIds, ctx.assistantEnabled);
    ctx.callbacks?.onToolCallComplete?.(tc.name, result);
    if (result.declined) guard.declined.add(askedAbout(tc));
    guard.records.push({
      key: screened.key,
      outcome: result.status === 'error' ? 'failed' : 'completed',
    });
    const settings = useAppStore.getState().settings;
    const resultBudget = toolResultCharBudget({
      contextLength: activeContextTokens(),
      promptChars: toolPromptChars(loopMessages, tools),
      replyReserveTokens: settings.maxTokens,
    });
    const resultContent = toolResultModelContent(result, resultBudget);
    if (result.status === 'ok' && resultContent.trim()) {
      successfulResults.push(resultContent);
    }
    const toolResultMsg: Message = {
      id: `tool-result-${Date.now()}-${tc.id || tc.name}`,
      role: 'tool',
      content: resultContent,
      timestamp: Date.now(),
      toolCallId: tc.id,
      toolName: tc.name,
      toolError: toolErrorForPerson(result),
      generationTimeMs: result.durationMs,
    };
    loopMessages.push(toolResultMsg);
    chatStore.addMessage(ctx.conversationId, toolResultMsg);
    executed += 1;
  }
  return { executed };
}
const MAX_LLM_RETRIES = 4;
const RETRY_BACKOFF_MS = 1000;
const CONTEXT_RELEASE_PAUSE_MS = 500;
function isNonRetryableError(msg: string): boolean {
  return (
    msg.includes('No model loaded') ||
    msg.includes('aborted') ||
    msg.includes('Remote provider') ||
    contextCompactionService.isContextFullError(msg) ||
    // A native decode/evaluation failure (llama_decode: failed to decode, ret=-1 →
    // "Failed to evaluate chunks", or an invalid-token abort) is FATAL and DETERMINISTIC: the
    // context/inputs that failed the decode will fail identically on every retry. Retrying it only
    // burns ~26s per attempt × 4 attempts of silent spinner (B13: "the vision thing failed and I
    // didn't get an error") before finally surfacing. Break immediately so the error reaches the
    // user and the loading state clears at once.
    /failed to decode|evaluate chunks|invalid token/i.test(msg)
  );
}
/** A server rejected the request because it couldn't compile the tool schemas into a
 *  grammar (llama.cpp: "failed to parse grammar" / "failed to initialize samplers"), or the model's own
 *  template has no place for them (LM Studio: "Error rendering prompt with jinja template").
 *  We can't know a server's grammar-compiler limits up front, so we detect it from the
 *  error and retry without tools rather than hard-failing the turn. Exported for tests. */
function isToolGrammarError(msg: string): boolean {
  return /parse grammar|initialize samplers|jinja/i.test(msg);
}

/** One remote generation attempt with the given tool set. */
/** A stream that emitted at least one token before failing — carried on the rejection so
 *  callers know a retry would DUPLICATE already-streamed output into the same consumer. */
type StreamedError = Error & { streamed?: boolean };

function remoteGenerateOnce(
  provider: any,
  args: {
    messages: Message[];
    tools: any[];
    thinkingEnabled: boolean;
    onStream?: (data: StreamToken) => void;
  },
): Promise<{
  fullResponse: string;
  toolCalls: ToolCall[];
  reasoningDetails?: Array<Record<string, unknown>>;
}> {
  const { messages, tools, thinkingEnabled, onStream } = args;
  const settings = useAppStore.getState().settings;
  const options: GenerationOptions = {
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    topP: settings.topP,
    tools,
    enableThinking: thinkingEnabled,
    reasoningBudget: settings.reasoningBudget,
  };
  let streamed = false;
  // OGAI-E reads the calls a phone's own model writes as text. An added server's model gets the same reader here.
  const offered = offeredTools({ tools, messages });
  const answer = new ToolRequestReader(offered);
  const thoughts = new ToolRequestReader(offered && []);
  const show = (part: StreamToken) => {
    if (part.content || part.reasoningContent) onStream?.(part);
  };
  return new Promise((resolve, reject) => {
    provider.generate(messages, options, {
      onToken: (token: string) => {
        streamed = true;
        show({ content: answer.add(token) });
      },
      onReasoning: (content: string) => {
        streamed = true;
        show({ reasoningContent: thoughts.add(content) });
      },
      onComplete: (result: CompletionResult) => {
        show({ reasoningContent: thoughts.end().text });
        show({ content: answer.end(result.cutOff).text });
        const own = cutOffCalls(result.toolCalls ?? [], !!result.cutOff).map(call => ({ id: call.id || `call-${Date.now()}`, function: call }));
        const read = offered && readToolRequests(result.content, offered, result.cutOff);
        resolve({
          fullResponse: read ? read.text : result.content,
          toolCalls: (own.length ? own : sentCalls(read?.calls ?? [])).map(parseToolCall),
          reasoningDetails: result.reasoningDetails,
        });
      },
      onError: (error: Error) => {
        logger.error(`[ToolLoop] onError — ${error.message}`);
        (error as StreamedError).streamed = streamed;
        reject(error);
      },
    });
  });
}

/** Call remote LLM provider with tools */
async function callRemoteLLMWithTools(
  messages: Message[],
  tools: any[],
  opts?: { onStream?: (data: StreamToken) => void; disableThinking?: boolean },
): Promise<{
  fullResponse: string;
  toolCalls: ToolCall[];
  reasoningDetails?: Array<Record<string, unknown>>;
}> {
  const activeServerId = useRemoteServerStore.getState().activeServerId;
  if (!activeServerId) throw new Error('No remote provider active');
  const provider = providerRegistry.getProvider(activeServerId);
  if (!provider) throw new Error('Remote provider not found');
  const settings = useAppStore.getState().settings;
  const thinkingEnabled =
    provider.capabilities.supportsThinking &&
    (provider.capabilities.thinkingLevelsOnly ||
      (!opts?.disableThinking && settings.thinkingEnabled));
  try {
    return await remoteGenerateOnce(provider, {
      messages,
      tools,
      thinkingEnabled,
      onStream: opts?.onStream,
    });
  } catch (e: any) {
    const msg = e?.message || String(e) || '';
    // The server couldn't compile our tool schemas into a grammar. Rather than strand the
    // turn on a "Generation Error", retry once WITHOUT tools so the user still gets an
    // answer. (The real fix is sending grammar-safe schemas — see pruneToolNoise — this
    // is the safety net for a schema/server combo we didn't anticipate.)
    // Only retry if the failed attempt streamed NOTHING — otherwise the retry would
    // stream a second answer into the same consumer, duplicating/corrupting the output.
    // A grammar 400 fails at request time (before any token), so the common case is clean.
    if (
      tools.length > 0 &&
      isToolGrammarError(msg) &&
      !(e as StreamedError).streamed
    ) {
      logger.warn(
        `[ToolLoop] remote rejected tool grammar; retrying without tools: ${msg.slice(
          0,
          140,
        )}`,
      );
      return remoteGenerateOnce(provider, {
        messages,
        tools: [],
        thinkingEnabled,
        onStream: opts?.onStream,
      });
    }
    throw e;
  }
}

async function callLocalWithRetry(
  messages: Message[],
  tools: any[],
  { onStream, toolChoice }: Pick<CallLLMOptions, 'onStream' | 'toolChoice'>,
): Promise<{
  fullResponse: string;
  toolCalls: ToolCall[];
  interrupted?: boolean;
}> {
  let lastError: any;
  for (let attempt = 0; attempt < MAX_LLM_RETRIES; attempt++) {
    try {
      return await llmService.generateResponseWithTools(messages, {
        tools,
        toolChoice,
        onStream,
      });
    } catch (e: any) {
      lastError = e;
      const msg = e?.message || String(e) || '';
      if (isNonRetryableError(msg) || attempt >= MAX_LLM_RETRIES - 1) break;
      await llmService.stopGeneration().catch(() => {});
      await new Promise<void>(resolve =>
        setTimeout(resolve, (attempt + 1) * RETRY_BACKOFF_MS),
      );
    }
  }
  throw new Error(
    lastError?.message ||
      String(lastError) ||
      'Unknown LLM error after tool execution',
  );
}

/** Is the active text engine LiteRT? Delegates to the engines.ts owner (getActiveEngineService) so
 *  "which engine is active" is defined ONCE — never re-derived from the store here. Loaded-readiness is a
 *  separate concern the caller (checkProviderReadiness) already gates before the loop runs. */
function isLiteRTActive(): boolean {
  return getActiveEngineService() === liteRTService;
}

/** True when generation is served by a remote provider (no on-device native context). Delegates to the
 *  engines.ts owner (isRemoteTextModelActive) — the single source for the activeServer+hasProvider+!localLoaded
 *  rule — plus the explicit caller override. */
function isUsingRemote(forceRemote?: boolean): boolean {
  return forceRemote || isRemoteTextModelActive();
}

/** On first iteration: last user message. On tool-result iterations: formatted tool results. */
function buildLiteRTSendText(messages: Message[]): string {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  const toolResults = messages
    .slice(lastUserIndex + 1)
    .filter(message => message.role === 'tool');
  if (toolResults.length > 0) {
    const parts = toolResults.map(m => `${m.toolName || 'tool'}: ${m.content}`);
    // The engine has dropped the turn that asked for these, so the question goes in again with them.
    const question = lastUserIndex >= 0 ? `${messages[lastUserIndex].content}\n\n` : '';
    return `${question}Tool results:\n${parts.join(
      '\n\n',
    )}\n\nPlease continue based on these results.`;
  }
  if (lastUserIndex >= 0) return messages[lastUserIndex].content;
  return '';
}

export function buildLiteRTHistory(
  messages: Message[],
): Array<{ role: 'user' | 'assistant'; content: string }> {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx <= 0) return [];
  return messages
    .slice(0, lastUserIdx)
    .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content)
    .map(m => ({
      role: m.role as 'user' | 'assistant',
      content: typeof m.content === 'string' ? m.content : '',
    }))
    .filter(h => h.content.trim() !== '');
}

/** Records the tool results a LiteRT native turn produced, so an empty final answer can
 *  still surface the fetched data instead of discarding it (Q5). */
interface LiteRTToolOutcome {
  results: string[];
  messages: Message[];
  limitReached: boolean;
}

function buildLiteRTToolCallHandler(
  ctx: ToolLoopContext,
  input: {
    conversationId: string;
    outcome?: LiteRTToolOutcome;
    initialMessages?: readonly Message[];
    tools?: readonly unknown[];
    turn?: TurnCalls;
  },
) {
  const { conversationId, outcome, initialMessages = [], tools = [], turn = newTurnCalls() } = input;
  const maxToolSteps = currentMaxToolSteps();
  const finalAnswerInstruction = toolLimitFinalAnswerInstruction(maxToolSteps);
  const { guard } = turn;
  let endedInstruction: string | undefined;
  const promptMessages: unknown[] = [...initialMessages];
  return async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> => {
    if (ctx.isAborted()) return 'Aborted';
    turn.made++;
    if (turn.made > maxToolSteps) {
      if (outcome) outcome.limitReached = true;
      return finalAnswerInstruction;
    }
    // Tool use already ended for a repeated or invalid call: keep telling the model to answer.
    if (endedInstruction) return endedInstruction;
    const toolCall: ToolCall = {
      id: `native-tc-${Date.now()}`,
      name,
      arguments: args as Record<string, any>,
    };
    const screened = screenToolCall(toolCall, tools, guard);
    if (screened.action === 'stop') {
      endedInstruction = screened.instruction;
      return `${screened.content}\n\n${screened.instruction}`;
    }
    if (screened.action === 'note') return screened.content;
    ctx.callbacks?.onToolCallStart?.(name, toolCall.arguments);
    toolCall.context = {
      conversationId: ctx.conversationId,
      ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
    };
    // Route EVERY outcome through the same contract as the JS loop: a throw becomes a
    // typed error result (it never crashes the native turn), and the string handed to
    // the model (toolResultModelContent) is never empty — a failure/empty is stated
    // explicitly rather than sent as "" or a bare "Error: ...", so the model can't
    // mistake it for a successful answer.
    const result = await executeToolCallSafely(toolCall, ctx.enabledToolIds, ctx.assistantEnabled);
    ctx.callbacks?.onToolCallComplete?.(name, result);
    if (result.declined) guard.declined.add(askedAbout(toolCall));
    guard.records.push({
      key: screened.key,
      outcome: result.status === 'error' ? 'failed' : 'completed',
    });
    const settings = useAppStore.getState().settings;
    const resultBudget = toolResultCharBudget({
      contextLength: activeContextTokens(),
      promptChars: toolPromptChars(promptMessages, tools),
      replyReserveTokens: settings.maxTokens,
    });
    const resultContent = toolResultModelContent(result, resultBudget);
    const toolCallMsg: Message = {
      id: `tc-${Date.now()}-${name}`,
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: toolCall.id,
          name,
          arguments: JSON.stringify(toolCall.arguments),
        },
      ],
      timestamp: Date.now(),
    };
    const toolResultMsg: Message = {
      id: `tr-${Date.now()}-${name}`,
      role: 'tool',
      content: resultContent,
      toolCallId: toolCall.id,
      toolName: name,
      toolError: toolErrorForPerson(result),
      timestamp: Date.now(),
    };
    useChatStore.getState().addMessage(conversationId, toolCallMsg);
    useChatStore.getState().addMessage(conversationId, toolResultMsg);
    promptMessages.push(toolCallMsg, toolResultMsg);
    outcome?.messages.push(toolCallMsg, toolResultMsg);
    if (result.status === 'ok') outcome?.results.push(resultContent);
    if (turn.made === maxToolSteps) {
      if (outcome) outcome.limitReached = true;
      return `${resultContent}\n\n${finalAnswerInstruction}`;
    }
    return resultContent;
  };
}

async function callLiteRTForLoop(
  conversationId: string,
  messages: Message[],
  opts: {
    tools: any[];
    onStream?: (data: StreamToken) => void;
    ctx?: ToolLoopContext;
    turn?: TurnCalls;
  },
): Promise<{
  fullResponse: string;
  toolCalls: ToolCall[];
  toolStepLimitReached?: boolean;
  completedToolMessages?: Message[];
  completedToolResults?: string[];
}> {
  const { tools, onStream, ctx, turn } = opts;
  const systemMsg = messages.find(m => m.role === 'system');
  const systemPrompt =
    typeof systemMsg?.content === 'string' ? systemMsg.content : '';
  const text = buildLiteRTSendText(messages);
  const history = buildLiteRTHistory(messages);
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  // Route media through the SAME seam the non-tool path uses (generationServiceHelpers),
  // not an inline re-derivation. modelInputAudioUris is transcript-only ([]), so a voice
  // note's stale audio path never reaches native (Q17: the tool-loop's own filter sent
  // the .wav → "File does not exist" crash). One media rule, both paths.
  const imageUris = modelInputImageUris(lastUser?.attachments);
  const audioUris = modelInputAudioUris(lastUser?.attachments);
  const liteRTSettings = useAppStore.getState().settings;
  const samplerConfig = {
    temperature: liteRTSettings.liteRTTemperature,
    topK: 40,
    topP: liteRTSettings.liteRTTopP,
  };
  // An audio- or image-only turn carries no text — generate from the media alone.
  if (!text && !imageUris?.length && !audioUris?.length) {
    return { fullResponse: '', toolCalls: [] };
  }
  await liteRTService.prepareConversation(conversationId, systemPrompt, {
    samplerConfig,
    thinking: liteRTSettings.thinkingEnabled,
    tools,
    history,
  });
  const outcome: LiteRTToolOutcome = {
    results: [],
    messages: [],
    limitReached: false,
  };
  const onToolCall = ctx
    ? buildLiteRTToolCallHandler(ctx, {
        conversationId,
        outcome,
        initialMessages: messages,
        tools,
        turn,
      })
    : undefined;
  let written: ToolCall[] = [];
  try {
    const fullResponse = await liteRTService.generateRaw(
      text,
      { imageUris, audioUris },
      {
        onToken: token => onStream?.({ content: token }),
        onReasoning: token => onStream?.({ reasoningContent: token }),
        onToolCall,
        onWrittenCalls: calls => { written = calls; },
      },
    );
    if (outcome.limitReached) {
      return {
        fullResponse: '',
        toolCalls: [],
        toolStepLimitReached: true,
        completedToolMessages: outcome.messages,
        completedToolResults: outcome.results,
      };
    }
    // Calls the engine recognised were run as it wrote. Those the model wrote as text are the loop's to run. Keep an
    // empty final response empty: completed tool output already has a visible owner in the Work
    // timeline and must not also be presented as if it were the model's answer.
    return {
      fullResponse,
      toolCalls: written,
      completedToolMessages: outcome.messages,
      completedToolResults: outcome.results,
    };
  } catch (e: any) {
    if (outcome.limitReached) {
      return {
        fullResponse: '',
        toolCalls: [],
        toolStepLimitReached: true,
        completedToolMessages: outcome.messages,
        completedToolResults: outcome.results,
      };
    }
    throw e;
  }
}

const TOOL_BEHAVIOR_GUIDANCE =
  '\n\nMake good use of the tools available to you. If you are uncertain or lack current information, use the appropriate tool rather than guessing. Never refuse or say you cannot help when a tool is available. For multiple distinct items, make a separate tool call for each. Call tools silently — do not announce them first. To find or look up content, prefer a general search tool (e.g. a tool whose name contains "search" or "fetch") before specialized query tools. If a tool returns an error, try a different tool that could accomplish the task before giving up.';

// Shared current-time parts, computed at send-time (on-device models have no clock).
function nowParts(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )}`;
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let dayOfWeek = '';
  let tz = '';
  try {
    dayOfWeek = now.toLocaleDateString(undefined, { weekday: 'long' });
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    // toLocaleDateString/Intl can be unavailable on some JS engines; date alone still helps.
  }
  return { dateStr, timeStr, dayOfWeek, tz };
}

/**
 * Date-only context for the SYSTEM prompt. On-device models have no clock, so this
 * lets them resolve day-relative phrasing ("tomorrow", "next Friday"). The date only
 * changes once a day, so the system prompt + tool schemas stay byte-identical across
 * turns and the (expensive ~800-token) prefix is reused from llama.rn's cache instead
 * of being re-prefilled every turn. The exact time lives elsewhere (see below) so it
 * never busts this prefix.
 */
function buildDateContext(parts: ReturnType<typeof nowParts>): string {
  const { dateStr, dayOfWeek, tz } = parts;
  const dayPart = dayOfWeek ? ` Today is ${dayOfWeek}.` : '';
  const tzPart = tz ? ` Timezone: ${tz}.` : '';
  return `\n\nThe current date is ${dateStr} (device local date, format YYYY-MM-DD).${dayPart}${tzPart} When the user refers to relative dates such as "today", "tomorrow", or "next Friday", resolve them against this current date.${LOCAL_TIME_RULE}`;
}

/** How the model reads the times below. In the system prompt, so it never changes between turns. */
const LOCAL_TIME_RULE =
  ' Each user message ends with the local time it was sent, in 24-hour form. The latest one is the time now. Use it only for questions about the time, and never mention it otherwise.';

/** A question answered later than this after it was sent (from the queue, or a retry) carries the time now. */
const SENT_JUST_NOW_MS = 5 * 60 * 1000;

/**
 * The local time on every user message, so a model with no clock can answer "what time is it" and
 * "in half an hour". Each message keeps its own sent time, so earlier turns stay byte-identical and
 * the phone reuses what it has already read.
 */
function withLocalTimes(messages: Message[], now = Date.now()): { messages: Message[]; latest: string } {
  const last = messages.map(m => m.role).lastIndexOf('user');
  let latest = '';
  const timed = messages.map((message, index) => {
    // Nothing was typed: a time alone would read as a question.
    if (message.role !== 'user' || !message.content?.trim()) return message;
    const late = index === last && now - message.timestamp > SENT_JUST_NOW_MS;
    const note = `\n\n[Local time ${nowParts(new Date(late ? now : message.timestamp)).timeStr}]`;
    if (index === last) latest = note;
    return { ...message, content: message.content + note };
  });
  return { messages: timed, latest };
}

function augmentSystemPromptForTools(
  messages: Message[],
  enabledToolIds: string[] = [],
  nativeToolCalling = false,
  /** Collects each addition's text by source, for the prompt breakdown. */
  hints: Record<string, string> = {},
): Message[] {
  const sysIdx = messages.findIndex(m => m.role === 'system');
  if (sysIdx === -1) {
    logger.log(
      `[ToolLoop] augmentSystemPrompt: NO system message - date NOT injected (enabledToolIds=[${enabledToolIds.join(
        ',',
      )}])`,
    );
    return messages;
  }
  const sys = messages[sysIdx];
  const existing = typeof sys.content === 'string' ? sys.content : '';
  // Extension text hints (e.g. MCP's "call tools using <mcp_tool_call>{…}") only make
  // sense when the model has NO native tool calling. With native tool calling the model
  // is already given the tools structurally; adding the text hint makes it emit a hybrid
  // format that neither llama.cpp nor our parsers recognise — breaking BOTH MCP and
  // built-in tool calls. So skip the hint whenever native tool calling is available.
  const extHintParts = nativeToolCalling
    ? []
    : getToolExtensions()
        .map(e => ({ id: e.id, text: e.getSystemPromptHint() }))
        .filter(hint => !!hint.text);
  const extHints = extHintParts.map(hint => hint.text).join('');
  for (const hint of extHintParts) hints[hint.id] = (hints[hint.id] ?? '') + hint.text;
  const parts = nowParts();
  // System prompt gets only the STABLE date (changes once a day) + tool guidance, so the
  // system+tools prefix stays cacheable turn-to-turn.
  const dateContext = buildDateContext(parts);
  hints.toolGuidance = TOOL_BEHAVIOR_GUIDANCE;
  hints.date = dateContext;
  const updatedSys = {
    ...sys,
    content: existing + TOOL_BEHAVIOR_GUIDANCE + dateContext + extHints,
  };
  const { messages: out, latest } = withLocalTimes([
    ...messages.slice(0, sysIdx),
    updatedSys,
    ...messages.slice(sysIdx + 1),
  ]);
  hints.exactTime = latest;
  logger.log(
    `[ToolLoop] augmentSystemPrompt: enabledToolIds=[${enabledToolIds.join(
      ',',
    )}] ` +
      `nativeToolCalling=${nativeToolCalling} dateInSystem=true localTimeOnMessages=${!!latest}`,
  );
  return out;
}

const DOCUMENT_BLOCK = /<documents>[\s\S]*?<\/documents>|<passages>[\s\S]*?<\/passages>/g;

const messageText = (message: Message | undefined): string =>
  typeof message?.content === 'string' ? message.content : '';

function documentTokens(text: string): number {
  return (text.match(DOCUMENT_BLOCK) ?? []).reduce(
    (sum, block) => sum + estimateTextTokens(block),
    0,
  );
}

/**
 * Where one model request's prompt goes, in estimated tokens (shared PromptBreakdown, as desktop
 * logs it). Documents are found by the shared <documents>/<passages> blocks wherever they sit.
 */
function loopPromptBreakdown(
  messages: Message[],
  tools: readonly unknown[],
  hintTexts: Record<string, string>,
) {
  const systemText = messages
    .filter(message => message.role === 'system')
    .map(messageText)
    .join('\n');
  let questionAt = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      questionAt = i;
      break;
    }
  }
  const hints: Record<string, number> = {};
  for (const [source, text] of Object.entries(hintTexts)) hints[source] = estimateTextTokens(text);
  const systemHintTokens = Object.entries(hints)
    .filter(([source]) => source !== 'exactTime')
    .reduce((sum, [, tokens]) => sum + tokens, 0);
  const systemDocuments = documentTokens(systemText);
  const questionText = messageText(messages[questionAt]);
  const questionDocuments = documentTokens(questionText);
  const conversation = messages.filter(message => message.role !== 'system');
  const questionIndex = questionAt < 0 ? -1 : conversation.indexOf(messages[questionAt]);
  const tokensOf = (list: Message[]): number =>
    list.reduce((sum, message) => sum + estimateTextTokens(messageText(message)), 0);
  return promptBreakdown({
    systemBase: estimateTextTokens(systemText) - systemHintTokens - systemDocuments,
    hints,
    tools: tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0,
    toolCount: tools.length,
    history: tokensOf(conversation.slice(0, Math.max(0, questionIndex))),
    documents: systemDocuments + questionDocuments,
    question:
      estimateTextTokens(questionText) - questionDocuments - (hints.exactTime ?? 0),
    toolResults: tokensOf(questionIndex < 0 ? conversation : conversation.slice(questionIndex + 1)),
  });
}

interface CallLLMOptions {
  onStream?: (data: StreamToken) => void;
  forceRemote?: boolean;
  disableThinking?: boolean;
  conversationId?: string;
  ctx?: ToolLoopContext;
  finalAnswerOnly?: boolean;
  /** 'none' keeps the tools in an on-device prompt and lets the model call none of them. */
  toolChoice?: 'auto' | 'none';
  /** The calls this reply has made so far. */
  turn?: TurnCalls;
}

/** Call LLM with retry+backoff for transient native context errors. */
async function callLLMWithRetry(
  messages: Message[],
  tools: any[],
  {
    onStream,
    forceRemote,
    disableThinking,
    conversationId,
    ctx,
    finalAnswerOnly,
    toolChoice,
    turn,
  }: CallLLMOptions = {},
): Promise<{
  fullResponse: string;
  toolCalls: ToolCall[];
  interrupted?: boolean;
  toolStepLimitReached?: boolean;
  completedToolMessages?: Message[];
  completedToolResults?: string[];
  reasoningDetails?: Array<Record<string, unknown>>;
}> {
  // Append tool-use behavioral guidance to the system prompt when tools are present.
  // Only covers the "when and how" — schemas are injected separately by each engine.
  // Also append extension system-prompt hints so the model knows about MCP/pro tools.
  // We shallow-copy messages to avoid mutating the caller's array.
  const exts = getToolExtensions();
  const extCount = exts.reduce((n, e) => n + e.enabledToolCount(), 0);
  const useRemote = isUsingRemote(forceRemote);
  // LiteRT (OpenApiTool), remote providers, and llama with a Jinja tool template all do
  // native tool calling — the text hint must be suppressed for them (see augmentSystemPromptForTools).
  const nativeToolCalling =
    (isLiteRTActive() && !!conversationId) ||
    useRemote ||
    llmService.supportsToolCalling();
  logger.log(
    `[ToolLoop] preLLM: tools=${tools.length} extCount=${extCount} ` +
      `enabledToolIds=[${(ctx?.enabledToolIds ?? []).join(',')}] ` +
      `willAugment=${
        !finalAnswerOnly && (tools.length > 0 || extCount > 0)
      } liteRT=${isLiteRTActive()} useRemote=${useRemote} nativeToolCalling=${nativeToolCalling}`,
  );
  const hintTexts: Record<string, string> = {};
  const augmentedMessages =
    !finalAnswerOnly && (tools.length > 0 || extCount > 0)
      ? augmentSystemPromptForTools(
          messages,
          ctx?.enabledToolIds,
          nativeToolCalling,
          hintTexts,
        )
      : messages;
  logger.log(
    `[ToolLoop] prompt breakdown ${JSON.stringify(
      loopPromptBreakdown(augmentedMessages, tools, hintTexts),
    )}`,
  );

  if (isLiteRTActive() && conversationId) {
    return callLiteRTForLoop(conversationId, augmentedMessages, {
      tools,
      onStream,
      ctx: finalAnswerOnly ? undefined : ctx,
      turn,
    });
  }
  if (useRemote) {
    try {
      return await callRemoteLLMWithTools(augmentedMessages, tools, {
        onStream,
        disableThinking,
      });
    } catch (e: any) {
      throw new Error(e?.message || String(e) || 'Remote LLM error');
    }
  }
  return callLocalWithRetry(augmentedMessages, tools, { onStream, toolChoice });
}

interface ToolLoopState {
  firstTokenFired: boolean;
  thinkingDoneFired: boolean;
  streamedContent: string;
  reasoningContent: string;
  successfulToolResults: string[];
  /** The tools every request of this reply carries. */
  tools: any[];
}

function buildStreamHandler(
  ctx: ToolLoopContext,
  state: ToolLoopState,
): ((data: StreamChunk) => void) | undefined {
  if (!ctx.onStream) return undefined;
  return (data: StreamChunk) => {
    if (ctx.isAborted()) return;
    const chunk = normalizeStreamChunk(data);
    // Only fire onThinkingDone when the first *content* token arrives — reasoning
    // tokens mean the model is still thinking, so keep isThinking=true until then.
    if (chunk.content && !state.firstTokenFired) {
      state.firstTokenFired = true;
      state.thinkingDoneFired = true;
      ctx.onThinkingDone();
      ctx.callbacks?.onFirstToken?.();
    }
    if (chunk.content) state.streamedContent += chunk.content;
    if (chunk.reasoningContent)
      state.reasoningContent += chunk.reasoningContent;
    ctx.onStream!(data);
  };
}

/** What a turn with nothing to show is stored as. Not an answer. */
export const NO_RESPONSE_TEXT = '_(No response)_';
/** The model still asked for a tool after its last allowed call, instead of answering. */
const TOOLS_BUT_NO_ANSWER_TEXT =
  'This model kept using tools and did not write an answer. Try again, or turn tools off for this question.';

function emitFinalResponse(
  ctx: ToolLoopContext,
  state: ToolLoopState,
  displayResponse: string,
): void {
  if (!state.streamedContent) {
    if (!state.thinkingDoneFired) {
      ctx.onThinkingDone();
      ctx.callbacks?.onFirstToken?.();
    }
    ctx.onFinalResponse(displayResponse || NO_RESPONSE_TEXT);
  }
}

/** The conversation as asked, with what the tools found added to the question and none of the calls. */
function questionWithResults(ctx: ToolLoopContext, results: string[]): Message[] {
  const last = ctx.messages.map(message => message.role).lastIndexOf('user');
  const found = results.join('\n\n').slice(0, toolResultCharBudget({
    contextLength: activeContextTokens(),
    promptChars: toolPromptChars(ctx.messages),
    replyReserveTokens: useAppStore.getState().settings.maxTokens,
  }));
  const note = found
    ? `Answer in plain words. Use these notes if they help, and what you know:\n\n${found}`
    : 'Answer in plain words from what you know.';
  return ctx.messages.map((message, index) =>
    index === last ? { ...message, content: `${message.content}\n\n${note}` } : message,
  );
}

/** The conversation with a note at the end of its last message, the newest tool result: everything before it
 *  stays as the model read it, and no extra turn is added (some chat templates refuse two in a row). */
function withLastResultNote(messages: Message[], note: string): Message[] {
  const last = messages[messages.length - 1];
  return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${note}` }];
}

/** Run one final model pass with completed results and no available tool execution path. */
async function emitToolLimitFinalAnswer(
  ctx: ToolLoopContext,
  state: ToolLoopState,
  loopMessages: Message[],
  maximum: number,
  completed: {
    messages?: Message[];
    results?: string[];
    /** Why tool use ended, when it was not the call limit (a repeated or invalid call). */
    instruction?: string;
  } = {},
): Promise<ToolLoopOutcome> {
  if (ctx.isAborted()) return { interrupted: true };
  loopMessages.push(...(completed.messages ?? []));
  state.successfulToolResults.push(...(completed.results ?? []));
  if (state.streamedContent || state.reasoningContent) {
    ctx.onStreamReset?.();
  }
  state.streamedContent = '';
  state.reasoningContent = '';
  state.firstTokenFired = false;
  const instruction = completed.instruction ?? toolLimitFinalAnswerInstruction(maximum);
  const options: CallLLMOptions = {
    onStream: buildStreamHandler(ctx, state),
    forceRemote: ctx.forceRemote,
    disableThinking: true,
    conversationId: ctx.conversationId,
  };
  const withoutTools = (messages: Message[]) =>
    callLLMWithRetry(messages, [], { ...options, finalAnswerOnly: true });
  // On the phone's own llama engine the tools stay in the prompt and only calling them is off. They open the
  // prompt, so dropping them made the model read the whole chat again (3.5 minutes on a Galaxy A52s), and
  // small models then answered worse, asking for one more tool instead.
  const answerAttempts = [
    () => isUsingRemote(ctx.forceRemote) || isLiteRTActive()
      ? withoutTools([
          { id: `tool-limit-final-${Date.now()}`, role: 'system', content: instruction, timestamp: Date.now() },
          ...loopMessages.filter(message => message.role !== 'system'),
        ])
      : callLLMWithRetry(withLastResultNote(loopMessages, instruction), state.tools, { ...options, ctx, toolChoice: 'none' }),
    // A small model copies the calls it sees above, so the second try shows it only the question and the results.
    () => withoutTools(questionWithResults(ctx, state.successfulToolResults)),
  ];
  // Tool use is over: a call here cannot run, so it is never the answer the person reads.
  logger.log(`[ToolLoop] tool use ended, asking for the answer: ${instruction.slice(0, 60)}`);
  const startOver = () => {
    ctx.onStreamReset?.();
    state.streamedContent = '';
    state.reasoningContent = '';
  };
  for (const attempt of answerAttempts) {
    let answered;
    try {
      answered = await attempt();
    } catch (error) {
      // The first try carries the whole tool conversation. When that does not fit, the second one does: it is
      // cut to the context. Failing here would run the turn, and every search in it, from the start.
      if (attempt !== answerAttempts[0] || !contextCompactionService.isContextFullError(error)) throw error;
      logger.log('[ToolLoop] the answer did not fit with every tool result, asking with the question and results only');
      startOver();
      continue;
    }
    const { fullResponse, interrupted } = answered;
    if (interrupted || ctx.isAborted()) return { interrupted: true };
    const displayResponse = readToolRequests(fullResponse, []).text;
    const onlyAskedForTools = !displayResponse || isOnlyToolCalls(displayResponse);
    if (!onlyAskedForTools) {
      emitFinalResponse(ctx, state, displayResponse);
      return { interrupted: false };
    }
    startOver();
  }
  emitFinalResponse(ctx, state, TOOLS_BUT_NO_ANSWER_TEXT);
  return { interrupted: false };
}

/** The routed tools each chat was last offered, by conversation, since the app opened. */
const routedInChat = new Map<string, Set<string>>();

/**
 * The routed tools a message is offered: the chat's own list, plus any of this message's strongest matches
 * it lacks. The tool list opens the prompt, so a list picked afresh for every message makes the model read
 * the whole chat again before its first word (OGAM #187). Past two routed lists the chat starts over from
 * this message's, so the prompt stays small.
 */
function routedForChat(conversationId: string, extSchemas: any[], routed: string[], strongest = routed): any[] {
  const before = routedInChat.get(conversationId);
  const grown = before ? new Set([...before, ...strongest]) : new Set(routed);
  const names = grown.size > MCP_TOOL_ROUTE_TOPK * 2 ? new Set(routed) : grown;
  routedInChat.set(conversationId, names);
  return extSchemas.filter(schema => names.has(schema.function.name));
}

/**
 * On-device two-pass tool routing. Built-in tools (few, tiny) are ALWAYS kept; the
 * routing pass only decides which of the many MCP/ext tools to include, so a small
 * model isn't handed every schema. The small model rarely emits the literal "none",
 * so the rule is simply: router names MCP tools → include those; names nothing
 * usable → keep built-in only (do NOT dump all MCP tools). A thrown error (genuine
 * failure) still falls back to everything so a real request is never stranded.
 *
 * LiteRT routes via its native session; llama routes ONLY on iOS (Metal
 * makes the extra prefill cheap — on Android llama it caused high TTFT). Remote
 * models keep the full set. Routing never enters chat/context.
 */
async function selectEffectiveSchemas(
  ctx: ToolLoopContext,
  builtInSchemas: any[],
  extSchemas: any[],
): Promise<any[]> {
  const toolNames = new Set(
    builtInSchemas
      .map(schema => schema?.function?.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0),
  );
  const uniqueExtSchemas = extSchemas.filter(schema => {
    const name = schema?.function?.name;
    if (typeof name !== 'string' || !name || toolNames.has(name)) return false;
    toolNames.add(name);
    return true;
  });
  const all = [...builtInSchemas, ...uniqueExtSchemas];
  const litertActive = isLiteRTActive();
  const llamaIosNative =
    !litertActive && Platform.OS === 'ios' && llmService.supportsToolCalling();
  const usingRemote = isUsingRemote();

  // MCP enabled on-device: route the many MCP/ext tools down with the embedding model
  // BEFORE generating, so the big model only prefills the relevant handful instead of
  // every schema (the time-to-first-token killer). Works on Android llama too, since
  // it runs on the tiny MiniLM context, not the main model. Built-in tools always stay.
  if (
    !usingRemote &&
    isMcpEnabled() &&
    uniqueExtSchemas.length > 0 &&
    all.length > TOOL_SELECTION_THRESHOLD
  ) {
    try {
      const selected = await selectToolsByEmbedding(
        getLastUserQuery(ctx.messages),
        uniqueExtSchemas,
        MCP_TOOL_ROUTE_TOPK,
      );
      const shortlist = uniqueExtSchemas.filter(s =>
        selected.includes(s.function.name),
      );
      if (litertActive || llamaIosNative) {
        try {
          const chosen = await selectRelevantTools(
            getLastUserQuery(ctx.messages),
            shortlist,
            litertActive
              ? undefined
              : (s, u) => llmService.generateToolSelection(s, u),
          );
          if (chosen !== null) {
            const names = shortlist.map(s => s.function.name).filter(name => chosen.includes(name));
            return [...builtInSchemas, ...routedForChat(ctx.conversationId, uniqueExtSchemas, names)];
          }
        } catch (error) {
          logger.warn(`[ToolLoop] tool selection failed; using embedding shortlist: ${String(error)}`);
        }
      }
      return [...builtInSchemas, ...routedForChat(ctx.conversationId, uniqueExtSchemas, selected, selected.slice(0, STRONGEST_MATCHES))];
    } catch (e) {
      logger.warn(
        `[ToolLoop] embedding tool routing failed; using all tools: ${String(
          e,
        )}`,
      );
      return all;
    }
  }

  const shouldRoute =
    !usingRemote &&
    (litertActive || llamaIosNative) &&
    uniqueExtSchemas.length > 0 &&
    all.length > TOOL_SELECTION_THRESHOLD;
  if (!shouldRoute) return all;

  // LiteRT routes on a throwaway native session (default); llama via a capped completion.
  const generate = litertActive
    ? undefined
    : (s: string, u: string) => llmService.generateToolSelection(s, u);
  try {
    // Route over the MCP/ext tools only — built-in tools are always kept.
    const selected = await selectRelevantTools(
      getLastUserQuery(ctx.messages),
      uniqueExtSchemas,
      generate,
    );
    // No MCP tool named (router said "none" OR just didn't name one) → built-in, and what the chat already has.
    return [...builtInSchemas, ...routedForChat(ctx.conversationId, uniqueExtSchemas, selected ?? [])];
  } catch (e) {
    logger.warn(
      `[ToolLoop] tool selection failed; using all tools: ${String(e)}`,
    );
    return all;
  }
}

/**
 * Run the tool-calling loop: call LLM → execute tools → re-inject results → repeat.
 * Returns when the model produces a final response with no tool calls.
 */
/** Outcome of a tool-loop turn. `interrupted` is PER-TURN truth (a user stop landed on this
 *  turn's completion) — callers must use it instead of the service's shared abort flag, which a
 *  CONCURRENT next turn resets (the race that painted 'No response' on a user-stopped turn). */
export interface ToolLoopOutcome {
  interrupted: boolean;
}

export async function runToolLoop(
  ctx: ToolLoopContext,
): Promise<ToolLoopOutcome> {
  const chatStore = useChatStore.getState();
  const offered = (always: boolean) =>
    getToolExtensions()
      .filter(e => !!e.alwaysOffered === always)
      .flatMap(e => e.getOpenAISchemas?.() ?? [])
      .filter(
        schema =>
          ctx.assistantEnabled ||
          !ASSISTANT_TOOL_NAMES.has(schema?.function?.name),
      );
  // Always-offered extension tools are kept with the built-in ones; only the rest are routed.
  const builtInSchemas = [...getToolsAsOpenAISchema(ctx.enabledToolIds), ...offered(true)];
  const extSchemas = offered(false);

  let effectiveSchemas = await selectEffectiveSchemas(
    ctx,
    builtInSchemas,
    extSchemas,
  );
  logger.log(`[ToolLoop] routed assistant=${ctx.assistantEnabled === true} tools=[${effectiveSchemas.map((schema: any) => schema?.function?.name).filter(Boolean).join(',')}]`);
  ctx.onToolsRouted?.(
    effectiveSchemas.map((s: any) => s?.function?.name).filter(Boolean),
  );

  const loopMessages = [...ctx.messages];
  const maxToolSteps = currentMaxToolSteps(isUsingRemote(ctx.forceRemote));
  // Every call this response made, declined or asked to repair, across rounds.
  const turn = newTurnCalls();
  let compactionRetries = 0;
  const offeredNames = new Set<string>(
    effectiveSchemas.map((schema: any) => schema?.function?.name).filter(Boolean),
  );
  const state: ToolLoopState = {
    firstTokenFired: false,
    thinkingDoneFired: false,
    streamedContent: '',
    reasoningContent: '',
    successfulToolResults: [],
    tools: effectiveSchemas,
  };
  for (let iteration = 0; iteration < maxToolSteps; iteration++) {
    if (ctx.isAborted()) {
      break;
    }

    // Defensive guard. The normal path emits this notice at the configured ceiling.
    if (turn.made >= maxToolSteps) {
      return emitToolLimitFinalAnswer(ctx, state, loopMessages, maxToolSteps);
    }

    state.streamedContent = '';
    state.reasoningContent = '';

    const onStream = buildStreamHandler(ctx, state);
    let completion;
    try {
      completion = await callLLMWithRetry(loopMessages, effectiveSchemas, {
        onStream,
        forceRemote: ctx.forceRemote,
        conversationId: ctx.conversationId,
        ctx,
        turn,
      });
    } catch (error) {
      if (
        compactionRetries < maxToolSteps &&
        contextCompactionService.isContextFullError(error)
      ) {
        const learnedLimit = learnRemoteContextLimit(error);
        const systemPrompt = loopMessages.find(message => message.role === 'system')?.content;
        const beforeChars = toolPromptChars(loopMessages, effectiveSchemas);
        const conversation = chatStore.conversations.find(
          item => item.id === ctx.conversationId,
        );
        const compacted = systemPrompt
          ? await contextCompactionService.compact({
              conversationId: ctx.conversationId,
              systemPrompt,
              allMessages: loopMessages,
              previousSummary: conversation?.compactionSummary,
              contextLength: activeLiteRTContextTokens() ?? learnedLimit,
              summarize: summarizeWithActiveEngine,
            }).catch(() => undefined)
          : undefined;
        if (
          compacted &&
          toolPromptChars(compacted, effectiveSchemas) < beforeChars
        ) {
          logger.log(
            `[ToolLoop] Context full - compacted ${loopMessages.length} messages to ${compacted.length} before retry`,
          );
          ctx.onStreamReset?.();
          state.streamedContent = '';
          state.reasoningContent = '';
          loopMessages.splice(0, loopMessages.length, ...compacted);
          chatStore.setIsThinking(true);
          compactionRetries += 1;
          iteration -= 1;
          continue;
        }
      }
      // The request fitted and the reply filled what was left. With nothing older to shorten, asking again
      // writes the same reply into the same space: what the person is reading stays, marked as cut off.
      if (state.streamedContent.trim() && contextCompactionService.isContextFullError(error)) {
        logger.warn('[ToolLoop] the reply filled the context window; keeping what was written');
        return { interrupted: false };
      }
      // Nothing left to shorten and it still does not fit: the tools go, or the same request fails again
      // and the person gets an error for a question the model could have answered. Not once words or
      // thoughts are shown: then the reply filled the context, and what was shown stays.
      if (
        iteration === 0 &&
        !state.streamedContent &&
        !state.reasoningContent &&
        effectiveSchemas.length > 0 &&
        state.successfulToolResults.length === 0 &&
        contextCompactionService.isContextFullError(error)
      ) {
        logger.warn(`[ToolLoop] the request does not fit with its ${effectiveSchemas.length} tools; asking without them`);
        effectiveSchemas = [];
        state.tools = [];
        offeredNames.clear();
        ctx.onToolsRouted?.([]);
        chatStore.setIsThinking(true);
        iteration -= 1;
        continue;
      }
      const corruptedSignature =
        error instanceof Error &&
        error.message.toLowerCase().includes('corrupted thought signature');
      if (!corruptedSignature || state.successfulToolResults.length === 0) {
        throw error;
      }
      logger.warn(
        '[ToolLoop] Signed reasoning chain was rejected; synthesizing from completed tool results',
      );
      ctx.onStreamReset?.();
      state.streamedContent = '';
      state.reasoningContent = '';
      state.firstTokenFired = false;
      const recoveryMessages: Message[] = [
        ...ctx.messages,
        {
          id: `signature-recovery-${Date.now()}`,
          role: 'user',
          content: `Answer the original request using only these completed tool results. Do not call more tools.\n\n${finalResponseFromToolResults(
            '',
            state.successfulToolResults,
          )}`,
          timestamp: Date.now(),
        },
      ];
      const recovered = await callLLMWithRetry(recoveryMessages, [], {
        onStream: buildStreamHandler(ctx, state),
        forceRemote: ctx.forceRemote,
        conversationId: ctx.conversationId,
        finalAnswerOnly: true,
      });
      if (recovered.interrupted || ctx.isAborted()) {
        return { interrupted: true };
      }
      emitFinalResponse(
        ctx,
        state,
        readToolRequests(recovered.fullResponse, []).text,
      );
      return { interrupted: false };
    }
    const {
      fullResponse,
      toolCalls,
      reasoningDetails,
      interrupted,
      toolStepLimitReached,
      completedToolMessages,
      completedToolResults,
    } = completion;

    // A user STOP landing mid-completion returns `interrupted` — the turn is OVER. Before this
    // guard, the interrupted (usually empty) result fell into the no-tools fallback below and
    // re-ran a FULL generation the user never asked for: a zombie that held the engine for
    // minutes (74s CPU prefill on-device) so every next send failed 'LLM service busy', and
    // whose empty output painted the wrong "No response / incompatible backend" card. Finalize
    // whatever streamed; issue NO further completions. When aborted, stopGeneration() owns the
    // partial-content cleanup — emit nothing here.
    if (interrupted || ctx.isAborted()) {
      // Streamed partial content is already in the store's streaming message: the aborted path is
      // finalized by stopGeneration(), the non-aborted path by generate()'s post-loop finalize.
      logger.log(
        `[ToolLoop] completion interrupted (aborted=${ctx.isAborted()}) — ending turn, no follow-up generation`,
      );
      return { interrupted: true };
    }

    if (toolStepLimitReached) {
      return emitToolLimitFinalAnswer(ctx, state, loopMessages, maxToolSteps, {
        messages: completedToolMessages,
        results: completedToolResults,
      });
    }

    const cappedToolCalls = callsWithinToolBudget(
      toolCalls,
      turn.made,
      maxToolSteps,
    );

    // No tool calls → model gave a final text response
    if (cappedToolCalls.length === 0) {
      // Empty response with tools — retry once without tools (some models choke on tool schemas).
      // Never after an abort: this retry is a FULL generation, the exact zombie a stop must kill.
      if (
        !state.streamedContent.trim() &&
        !fullResponse.trim() &&
        !ctx.isAborted()
      ) {
        logger.warn(
          `[ToolLoop] the model returned nothing (step ${iteration + 1}, tools offered=${offeredNames.size}); asking again without tools`,
        );
        // The answer comes from a prompt with no tools, so the details card must not list any, unless
        // the model already used one this turn (LiteRT runs its calls inside the first step).
        if (iteration === 0 && !completedToolMessages?.length) ctx.onToolsRouted?.([]);
        state.streamedContent = '';
        state.reasoningContent = '';
        state.firstTokenFired = false;
        const fallbackOnStream = buildStreamHandler(ctx, state);
        const { fullResponse: fallbackResp } = await callLLMWithRetry(
          loopMessages,
          [],
          {
            onStream: fallbackOnStream,
            forceRemote: ctx.forceRemote,
            disableThinking: true,
            conversationId: ctx.conversationId,
            ctx,
          },
        );
        emitFinalResponse(
          ctx,
          state,
          fallbackResp,
        );
        return { interrupted: false };
      }
      emitFinalResponse(ctx, state, fullResponse);
      return { interrupted: false };
    }

    // What LiteRT already ran in this step comes before the calls it left.
    loopMessages.push(...(completedToolMessages ?? []));
    state.successfulToolResults.push(...(completedToolResults ?? []));

    // Execute the tool calls
    // The reasoning that led to this tool call becomes a completed assistant message below. Start a
    // fresh live segment before the next model round so observers do not append the next thought to
    // every thought that has already been consumed and rendered above.
    ctx.onStreamReset?.();

    const assistantMsg: Message = {
      id: `tool-assist-${Date.now()}-${iteration}`,
      role: 'assistant',
      content: fullResponse || state.streamedContent || '',
      timestamp: Date.now(),
      // Persist this round's reasoning on the tool-call message so the chain-of-thought
      // that LED to the tool call survives in the transcript (OD14) — without it the
      // thinking visibly vanishes when the tool fires and only reappears on the final
      // answer, losing the pre-tool-call reasoning (a killer-demo feature). Each round's
      // thinking stays attached to its own message, so both rounds are kept.
      ...(state.reasoningContent.trim()
        ? { reasoningContent: state.reasoningContent.trim() }
        : {}),
      toolCalls: cappedToolCalls.map(tc => ({
        id: tc.id,
        name: tc.name,
        arguments: JSON.stringify(tc.arguments),
      })),
    };
    loopMessages.push({
      ...assistantMsg,
      ...(reasoningDetails?.length ? { reasoningDetails } : {}),
    });
    chatStore.addMessage(ctx.conversationId, assistantMsg);

    const executedRound = await executeToolCalls(ctx, {
      toolCalls: cappedToolCalls,
      loopMessages,
      tools: effectiveSchemas,
      successfulResults: state.successfulToolResults,
      guard: turn.guard,
    });
    turn.made += executedRound.executed;

    if (ctx.isAborted()) {
      return { interrupted: true };
    }

    if (executedRound.stopInstruction) {
      return emitToolLimitFinalAnswer(ctx, state, loopMessages, maxToolSteps, {
        instruction: executedRound.stopInstruction,
      });
    }

    if (turn.made >= maxToolSteps) {
      return emitToolLimitFinalAnswer(ctx, state, loopMessages, maxToolSteps);
    }

    chatStore.setIsThinking(true);
    // The pause exists to let an on-device llama context settle between the tool
    // result and the next prefill. Remote providers have no native context to
    // release, so skip the dead time there — it only inflated MCP latency per turn.
    if (!isUsingRemote(ctx.forceRemote)) {
      await new Promise<void>(resolve =>
        setTimeout(resolve, CONTEXT_RELEASE_PAUSE_MS),
      );
    }
  }
  // Reached only via the top-of-iteration abort break or iteration exhaustion.
  return { interrupted: ctx.isAborted() };
}
