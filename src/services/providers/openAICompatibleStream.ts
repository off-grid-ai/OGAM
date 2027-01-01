/**
 * OpenAI-Compatible Provider — streaming utilities
 * processDelta, finishContent, generateOllamaChatImpl
 */
import type { ReplyPart, ThinkingReader } from '@ogai/react-native';
import { createNDJSONStreamingRequest, sendAdapted } from '../httpClient';
import { remoteAuthorizationHeaders } from '../remoteTransportPolicy';
import logger from '../../utils/logger';
import type { StreamCallbacks } from './types';
import type {
  OpenAIChatMessage,
  OpenAIToolCall,
  OpenAIStreamState,
  OllamaChatRequest,
} from './openAICompatibleTypes';

/** Context passed to processDelta */
interface DeltaCtx {
  thinkingEnabled: boolean;
  callbacks: StreamCallbacks;
  /** OGAI-E's reader: it tells the thinking from the answer in `content`. */
  reader: ThinkingReader;
}

type DeltaShape = {
  content?: string;
  reasoning_content?: string;
  reasoning?: string;
  thinking?: string;
  reasoning_details?: Array<Record<string, unknown>>;
  tool_calls?: Array<{
    index?: number; id?: string; type?: string;
    function?: { name?: string; arguments?: string };
  }>;
};

function processToolCallChunk(
  tc: NonNullable<DeltaShape['tool_calls']>[0],
  state: OpenAIStreamState,
): void {
  if (tc.id) {
    state.currentToolCall = { id: tc.id, type: 'function', function: { name: '', arguments: '' } };
    state.toolCalls.push(state.currentToolCall as OpenAIToolCall);
  }
  if (tc.function?.name && state.currentToolCall?.function) {
    state.currentToolCall.function.name = tc.function.name;
  }
  if (tc.function?.arguments && state.currentToolCall?.function) {
    state.currentToolCall.function.arguments += tc.function.arguments;
  }
}

function showParts(parts: ReplyPart[], state: OpenAIStreamState, ctx: DeltaCtx): void {
  for (const { text, thinking } of parts) {
    if (!thinking) {
      state.fullContent += text;
      ctx.callbacks.onToken(text);
    } else if (ctx.thinkingEnabled) {
      state.fullReasoningContent += text;
      ctx.callbacks.onReasoning?.(text);
    }
  }
}

/** The reply ended: show what was held back in case it was the start of a mark. */
export function finishContent(state: OpenAIStreamState, ctx: DeltaCtx): void {
  showParts(ctx.reader.end(), state, ctx);
}

/**
 * Process a streaming delta — extracted to reduce complexity of the SSE event handler.
 * Mutates state.fullContent, state.fullReasoningContent, state.toolCalls, state.currentToolCall.
 */
export function processDelta(
  delta: DeltaShape,
  state: OpenAIStreamState,
  ctx: DeltaCtx,
): void {
  // Shape only: streamed text and tool arguments never go in the log.
  logger.log(`[WIRE-REMOTE] ${JSON.stringify({ keys: Object.keys(delta ?? {}) })}`);
  if (delta.content) showParts(ctx.reader.add(delta.content), state, ctx);

  // Reasoning content — check all known field names across providers:
  // - delta.reasoning_content (LM Studio)
  // - delta.reasoning         (Ollama /v1/chat/completions)
  // - delta.thinking          (kept as fallback)
  if (delta.reasoning_details?.length) {
    (state.reasoningDetails ??= []).push(...delta.reasoning_details);
  }
  const structuredReasoning = (delta.reasoning_details || [])
    .map(detail => typeof detail.text === 'string'
      ? detail.text
      : typeof detail.summary === 'string' ? detail.summary : '')
    .filter(Boolean)
    .join('');
  const reasoningDelta = delta.reasoning_content || delta.reasoning || delta.thinking || structuredReasoning;
  // A DEDICATED reasoning field means the remote model chose to emit reasoning — surface
  // it regardless of the local thinkingEnabled toggle. Remote has no thinking toggle, so
  // gating on it dropped reasoning LM Studio actually sent (B16); providers that CAN be
  // told not to think (Ollama's `think` param) simply won't send this field when off.
  if (reasoningDelta) {
    state.fullReasoningContent += reasoningDelta;
    ctx.callbacks.onReasoning?.(reasoningDelta);
  }

  if (delta.tool_calls) {
    for (const tc of delta.tool_calls) {
      processToolCallChunk(tc, state);
    }
  }
}

/** Build the completion result from accumulated Ollama tool calls */
function buildOllamaCompletion(
  fullContent: string,
  fullReasoningContent: string,
  accumulatedToolCalls: OpenAIToolCall[],
  cutOff: boolean,
): { content: string; reasoningContent?: string; meta: { gpu: boolean; gpuBackend: string }; toolCalls?: Array<{ id: string; name: string; arguments: string }>; cutOff: boolean } {
  return {
    cutOff,
    content: fullContent,
    reasoningContent: fullReasoningContent || undefined,
    meta: { gpu: false, gpuBackend: 'Remote' },
    toolCalls: accumulatedToolCalls.length > 0 ? accumulatedToolCalls.map(tc => ({
      id: tc.id, name: tc.function.name,
      arguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments),
    })) : undefined,
  };
}

/** NDJSON line handler state for Ollama streaming */
interface OllamaStreamState {
  fullContent: string;
  fullReasoningContent: string;
  completeCalled: boolean;
  streamErrorOccurred: boolean;
  accumulatedToolCalls: OpenAIToolCall[];
}

/** Process a single NDJSON line from Ollama's /api/chat streaming response */
function handleOllamaChatLine(
  line: Record<string, unknown>,
  streamState: OllamaStreamState,
  req: { callbacks: StreamCallbacks; signal: AbortSignal; abort: () => void },
): void {
  if (req.signal.aborted) return;
  logger.log(`[WIRE-OLLAMA] ${JSON.stringify({ keys: Object.keys(line ?? {}), done: (line as { done?: unknown })?.done })}`);

  if (line.error) {
    streamState.streamErrorOccurred = true;
    req.callbacks.onError(new Error(typeof line.error === 'string' ? line.error : JSON.stringify(line.error)));
    req.abort();
    return;
  }

  const msg = line.message as {
    role?: string; content?: string; thinking?: string; tool_calls?: OpenAIToolCall[]
  } | undefined;
  if (msg) {
    if (msg.thinking) { streamState.fullReasoningContent += msg.thinking; req.callbacks.onReasoning?.(msg.thinking); }
    if (msg.content) { streamState.fullContent += msg.content; req.callbacks.onToken(msg.content); }
    // Collect tool_calls from every message (they arrive in done:false chunks)
    if (msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        if (tc.function?.name) {
          logger.log(`[OllamaChat] tool_call: ${tc.function.name}`);
          streamState.accumulatedToolCalls.push(tc);
        }
      }
    }
  }

  if (line.done) {
    logger.log(`[OllamaChat] stream done — content=${streamState.fullContent.length}, reasoning=${streamState.fullReasoningContent.length}, toolCalls=${streamState.accumulatedToolCalls.length}`);
    streamState.completeCalled = true;
    req.callbacks.onComplete(buildOllamaCompletion(streamState.fullContent, streamState.fullReasoningContent, streamState.accumulatedToolCalls, line.done_reason === 'length'));
  }
}

/**
 * Generate using Ollama's native /api/chat endpoint (NDJSON streaming).
 * Supports think: true/false for reasoning control.
 */
export async function generateOllamaChatImpl(
  openaiMessages: OpenAIChatMessage[],
  req: OllamaChatRequest,
): Promise<void> {
  const { options, callbacks, signal, endpoint, modelId, abort } = req;
  const thinkingEnabled = options.enableThinking !== false;
  const think = req.thinkingLevelsOnly
    ? !options.reasoningBudget ? 'medium'
      : options.reasoningBudget <= 1024 ? 'low'
        : options.reasoningBudget <= 4096 ? 'medium' : 'high'
    : thinkingEnabled;

  // Convert to Ollama message format
  // Convert tool_calls arguments from JSON strings to objects for Ollama's native format
  const convertToolCalls = (tcs: OpenAIToolCall[] | undefined) => {
    if (!tcs) return undefined;
    return tcs.map(tc => ({
      ...tc,
      function: {
        ...tc.function,
        arguments: typeof tc.function.arguments === 'string'
          ? (() => { try { return JSON.parse(tc.function.arguments); } catch { return tc.function.arguments; } })()
          : tc.function.arguments,
      },
    }));
  };

  // Images go in a top-level `images` array as raw base64 (strip data:...;base64, prefix)
  const ollamaMessages = openaiMessages.map(m => {
    const toolCalls = convertToolCalls(m.tool_calls);
    if (typeof m.content === 'string') {
      return {
        role: m.role, content: m.content,
        ...(toolCalls && { tool_calls: toolCalls }),
        ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
      };
    }
    const parts = m.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    const text = parts.find(p => p.type === 'text')?.text ?? '';
    const images = parts
      .filter(p => p.type === 'image_url')
      .map(p => {
        const url = p.image_url?.url ?? '';
        // Strip data:image/...;base64, prefix — Ollama expects raw base64
        const b64Match = /^data:[^;]+;base64,(.+)$/.exec(url);
        return b64Match ? b64Match[1] : url;
      });
    return {
      role: m.role, content: text,
      ...(images.length > 0 && { images }),
      ...(toolCalls && { tool_calls: toolCalls }),
      ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
    };
  });

  const requestBody: Record<string, unknown> = {
    model: modelId, messages: ollamaMessages, stream: true, think,
    ...(options.tools && options.tools.length > 0 && { tools: options.tools }),
    options: {
      ...(options.temperature !== undefined && { temperature: options.temperature }),
      // num_predict intentionally omitted — Ollama defaults to -1 (until natural stop).
      // A client-side cap truncates reasoning models mid-<think>.
      ...(options.topP !== undefined && { top_p: options.topP }),
    },
  };

  let baseUrl = endpoint;
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  const url = `${baseUrl}/api/chat`;

  const streamState: OllamaStreamState = {
    fullContent: '',
    fullReasoningContent: '',
    completeCalled: false,
    streamErrorOccurred: false,
    accumulatedToolCalls: [],
  };

  try {
    const headers = remoteAuthorizationHeaders(endpoint, req.apiKey);
    await sendAdapted({ endpoint, modelId }, requestBody, body =>
      createNDJSONStreamingRequest(url, { body, headers, signal }, (line) => {
        handleOllamaChatLine(line, streamState, { callbacks, signal, abort });
      }));

    if (!streamState.completeCalled && !streamState.streamErrorOccurred) {
      callbacks.onComplete(buildOllamaCompletion(streamState.fullContent, streamState.fullReasoningContent, streamState.accumulatedToolCalls, true));
    }
  } catch (error) {
    if (signal.aborted) { callbacks.onComplete({ content: '', meta: { gpu: false } }); return; }
    callbacks.onError(error instanceof Error ? error : new Error(String(error)));
  }
}
