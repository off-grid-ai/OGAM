/**
 * The phone's Gateway: other devices on the same Wi-Fi use this phone's text model through the
 * OpenAI-compatible API, with a key. The wire format lives in @offgrid/models (gateway-wire); this
 * file is the phone's side of it: the socket, the model, the key and the switch.
 *
 * Android keeps it running with the screen off through the same foreground service Sync uses. iOS
 * stops apps from serving in the background, so there it answers while Off Grid AI is open.
 */
import type TcpSocketModule from 'react-native-tcp-socket';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';
import { getIpAddress } from 'react-native-device-info';
import {
  GATEWAY_DEFAULT_PORT,
  GATEWAY_SSE_DONE,
  GATEWAY_SSE_HEAD,
  gatewayBearerMatches,
  gatewayChatChunk,
  gatewayChatCompletion,
  gatewayError,
  gatewayModelList,
  gatewayResponse,
  gatewaySseEvent,
  parseGatewayRequest,
  readGatewayChatRequest,
  routeGatewayRequest,
  type GatewayHttpRequest,
} from '@offgrid/models';
import { t } from '@offgrid/i18n';
import { llmService } from './llm';
import { liteRTService } from './litert';
import { getActiveEngineService } from './engines';
import { generationService } from './generationService';
import { activeModelService } from './activeModelService';
import { holdBackgroundResidency, releaseBackgroundResidency } from './backgroundResidency';
import { useAppStore } from '../stores';
import { usePhoneGatewayStore } from '../stores/phoneGatewayStore';
import type { Message } from '../types';
import {
  maxPartialTagSuffix,
  parseModelOutput,
  REASONING_DELIMITERS,
  TOOL_CALL_CLOSERS,
  TOOL_CALL_OPENERS,
} from '../utils/messageContent';
import logger from '../utils/logger';

type Server = ReturnType<typeof TcpSocketModule.createServer>;
type Socket = Parameters<NonNullable<Parameters<typeof TcpSocketModule.createServer>[1]>>[0];

/**
 * Loaded when the Gateway starts, so screens that only show it never load the socket module.
 * The library replaces module.exports, so a bare require has no `.default` on the device.
 */
const tcp = (): typeof TcpSocketModule => {
  const loaded = require('react-native-tcp-socket');
  return loaded.default ?? loaded;
};

const ENABLED_KEY = 'phoneGateway.enabled';
const KEY_SERVICE = 'offgrid-phone-gateway';
const CONVERSATION = 'phone-gateway';
/** Ports tried in turn when the usual one is taken by another app. */
const PORT_TRIES = 5;
/** A client has this long to send its whole request; a half-sent one is closed after it. */
const REQUEST_DEADLINE_MS = 30_000;
/** Open connections at once. More than a household's devices; the rest are turned away. */
const MAX_SOCKETS = 32;
/** Every tag the parser hides. A stream holds back a half-written one until it is complete. */
const STREAM_TAGS = [
  ...REASONING_DELIMITERS.flatMap(d => [d.open, d.close]),
  ...TOOL_CALL_OPENERS,
  ...TOOL_CALL_CLOSERS,
];

let server: Server | null = null;
const sockets = new Set<Socket>();
/** One answer at a time: the phone runs one model, so requests wait their turn. */
let turn: Promise<unknown> = Promise.resolve();

const store = () => usePhoneGatewayStore.getState();

function randomKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `ogk_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The key other devices send. Made the first time it is asked for, kept in the Keychain. */
export async function phoneGatewayKey(): Promise<string> {
  const saved = await Keychain.getGenericPassword({ service: KEY_SERVICE });
  if (saved && saved.password) return saved.password;
  return newPhoneGatewayKey();
}

/** Replace the key. Devices using the old one stop getting answers until they get the new one. */
export async function newPhoneGatewayKey(): Promise<string> {
  const key = randomKey();
  await Keychain.setGenericPassword('gateway', key, { service: KEY_SERVICE });
  cachedKey = key;
  return key;
}

let cachedKey: string | null = null;

/** The name other devices see in /v1/models: the chosen text model. */
function servedModelName(): string | null {
  const { downloadedModels, activeModelId, loadedTextModelId } = useAppStore.getState();
  const id = loadedTextModelId ?? activeModelId;
  if (!id) return null;
  return downloadedModels.find(m => m.id === id)?.name ?? id;
}

function send(socket: Socket, text: string): void {
  try {
    socket.write(text);
  } catch {
    /* The client left; nothing to tell it. */
  }
}

/** Write and close in one call: a write followed at once by end() can close before the bytes leave. */
function finish(socket: Socket, text: string): void {
  try {
    socket.end(text);
  } catch {
    /* The client left; nothing to tell it. */
  }
}

function reply(socket: Socket, status: number, body?: unknown): void {
  finish(socket, gatewayResponse(status, body));
}

function counted(): void {
  store().set({ served: store().served + 1, lastUsedAt: Date.now() });
}

/** Text the parser can judge now: what streamed so far, less a tag that is still half written. */
function settled(text: string): string {
  return text.slice(0, text.length - maxPartialTagSuffix(text, STREAM_TAGS));
}

type EngineRun = {
  maxTokens?: number;
  onToken?: (content: string, reasoning: string) => void;
};

/**
 * The engine the chosen model runs on. A GGUF model answers through llama.cpp, a LiteRT model
 * through LiteRT, the same split the chat screen makes.
 */
function textEngine() {
  const lite = getActiveEngineService() === liteRTService;
  return {
    loaded: (): boolean => (lite ? liteRTService.isModelLoaded() : llmService.isModelLoaded()),
    // LiteRT keeps no busy flag of its own; while it is the chat's engine, a chat reply means busy.
    busy: (): boolean => (lite ? generationService.getState().isGenerating : llmService.isCurrentlyGenerating()),
    stop: (): Promise<void> => (lite ? liteRTService.stopGeneration() : llmService.stopGeneration()),
    run: async (messages: Message[], options: EngineRun): Promise<{ content: string; reasoning: string }> => {
      if (!lite) {
        await llmService.prepareConversationBoundary(CONVERSATION);
        let reasoning = '';
        const content = await llmService.generateResponse(messages, {
          maxTokens: options.maxTokens,
          onStream: token => options.onToken?.(token.content ?? '', token.reasoningContent ?? ''),
          onComplete: result => { reasoning = result.reasoningContent ?? ''; },
        });
        return { content, reasoning };
      }
      // LiteRT keeps a conversation: each Gateway request is its own, with the earlier turns as history.
      const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
      const talk = messages.filter(m => m.role === 'user' || m.role === 'assistant');
      const last = talk[talk.length - 1];
      const history = talk.slice(0, -1).map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));
      await liteRTService.prepareConversation(`${CONVERSATION}-${Date.now()}`, system, { history });
      let reasoning = '';
      const content = await liteRTService.generateRaw(last?.content ?? '', undefined, {
        onToken: token => options.onToken?.(token, ''),
        onReasoning: token => { reasoning += token; options.onToken?.('', token); },
      });
      return { content, reasoning };
    },
  };
}

async function answerChat(socket: Socket, request: GatewayHttpRequest, isOpen: () => boolean): Promise<void> {
  // A client that left while it waited its turn gets nothing: the phone's model stays free.
  if (!isOpen()) return;
  const chat = readGatewayChatRequest(request.body);
  if (!chat.ok) return reply(socket, 400, gatewayError(chat.error));
  const modelId = useAppStore.getState().activeModelId;
  const engine = textEngine();
  if (!engine.loaded() && !modelId) {
    return reply(socket, 503, gatewayError(t('No text model is chosen on this phone yet.'), 'model_not_ready'));
  }
  if (engine.busy()) {
    return reply(socket, 503, gatewayError(t('This phone is answering something else. Try again in a moment.'), 'busy'));
  }
  try {
    if (!engine.loaded() && modelId) await activeModelService.loadTextModel(modelId);
  } catch (error) {
    logger.warn(`[GATEWAY] model not ready: ${String(error)}`);
    return reply(socket, 503, gatewayError(t('The model on this phone could not be loaded.'), 'model_not_ready'));
  }
  if (!isOpen()) return;
  const now = Date.now();
  const messages: Message[] = chat.turns.map((turnItem, i) => ({
    id: `gateway-${now}-${i}`,
    role: turnItem.role,
    content: turnItem.content,
    timestamp: now,
  }));
  const meta = { id: `chatcmpl-${now.toString(36)}`, model: servedModelName() ?? 'off-grid-ai', created: Math.floor(now / 1000) };
  counted();
  if (!chat.stream) {
    const result = await engine.run(messages, { maxTokens: chat.maxTokens });
    // The same split the chat screen makes: no raw <think> tags or control tokens leave the phone.
    const out = parseModelOutput(result.content, result.reasoning);
    return reply(socket, 200, gatewayChatCompletion({ ...meta, content: out.answer, reasoning: out.reasoning ?? '', finishReason: 'stop' }));
  }
  send(socket, GATEWAY_SSE_HEAD);
  send(socket, gatewaySseEvent(gatewayChatChunk({ ...meta, delta: { role: 'assistant' } })));
  // Parse what has streamed so far each time and send only what is new, so tags split over
  // tokens never leak and the answer matches what the chat screen would show. A tag still
  // half written at the end waits for its next token before anything after it is judged.
  let rawContent = '';
  let rawReasoning = '';
  let sentAnswer = '';
  let sentReasoning = '';
  const newPart = (full: string, sent: string): string => (full.startsWith(sent) ? full.slice(sent.length) : '');
  const flush = (content: string, reasoning: string): void => {
    const out = parseModelOutput(content, reasoning || null);
    const newAnswer = newPart(out.answer, sentAnswer);
    const newReasoning = newPart(out.reasoning ?? '', sentReasoning);
    if (!newAnswer && !newReasoning) return;
    sentAnswer += newAnswer;
    sentReasoning += newReasoning;
    const delta = {
      ...(newAnswer ? { content: newAnswer } : {}),
      ...(newReasoning ? { reasoning_content: newReasoning } : {}),
    };
    send(socket, gatewaySseEvent(gatewayChatChunk({ ...meta, delta })));
  };
  await engine.run(messages, {
    maxTokens: chat.maxTokens,
    onToken: (content, reasoning) => {
      if (!isOpen()) {
        engine.stop().catch(() => undefined);
        return;
      }
      rawContent += content;
      rawReasoning += reasoning;
      flush(settled(rawContent), settled(rawReasoning));
    },
  });
  // The model has finished: whatever was held back as a possible tag is plain text after all.
  if (isOpen()) flush(rawContent, rawReasoning);
  send(socket, gatewaySseEvent(gatewayChatChunk({ ...meta, delta: {}, finishReason: 'stop' })));
  finish(socket, GATEWAY_SSE_DONE);
}

async function answer(socket: Socket, request: GatewayHttpRequest, isOpen: () => boolean): Promise<void> {
  const route = routeGatewayRequest(request.method, request.path);
  if (route === 'preflight') return reply(socket, 204);
  if (route === 'health') return reply(socket, 200, { ok: true, app: 'Off Grid AI', model: servedModelName() });
  if (route === 'not-found') return reply(socket, 404, gatewayError(t('This phone serves /v1/models and /v1/chat/completions.')));
  if (route === 'method-not-allowed') return reply(socket, 405, gatewayError(t('That method is not used on this path.')));
  const key = cachedKey ?? (cachedKey = await phoneGatewayKey());
  if (!gatewayBearerMatches(request.headers.authorization, key)) {
    return reply(socket, 401, gatewayError(t('Send this phone\'s Gateway key as a Bearer token.'), 'authentication_error'));
  }
  if (route === 'models') {
    const name = servedModelName();
    counted();
    return reply(socket, 200, gatewayModelList(name ? [{ id: name }] : [], Math.floor(Date.now() / 1000)));
  }
  const work = turn.then(() => answerChat(socket, request, isOpen));
  turn = work.catch(() => undefined);
  try {
    await work;
  } catch (error) {
    logger.warn(`[GATEWAY] chat failed: ${String(error)}`);
    reply(socket, 500, gatewayError(t('The model stopped before it finished.'), 'server_error'));
  }
}

function onConnection(socket: Socket): void {
  if (sockets.size >= MAX_SOCKETS) {
    socket.destroy();
    return;
  }
  sockets.add(socket);
  let received = new Uint8Array(0);
  let handled = false;
  let open = true;
  // Only the request has a deadline. Once it is in, an answer takes as long as the model needs.
  const deadline = setTimeout(() => {
    if (!handled) socket.destroy();
  }, REQUEST_DEADLINE_MS);
  socket.on('data', chunk => {
    if (handled) return;
    try {
      read(chunk);
    } catch (error) {
      logger.warn(`[GATEWAY] could not read a request: ${String(error)}`);
      handled = true;
      socket.destroy();
    }
  });
  const read = (chunk: string | Uint8Array): void => {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
    const next = new Uint8Array(received.length + bytes.length);
    next.set(received);
    next.set(bytes, received.length);
    received = next;
    const parsed = parseGatewayRequest(received);
    if (parsed.state === 'incomplete') return;
    handled = true;
    clearTimeout(deadline);
    if (parsed.state === 'too-large') return reply(socket, 413, gatewayError(t('The request is too large.')));
    if (parsed.state === 'bad') return reply(socket, 400, gatewayError(parsed.reason));
    answer(socket, parsed.request, () => open).catch(error => {
      logger.warn(`[GATEWAY] request failed: ${String(error)}`);
      socket.destroy();
    });
  };
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    open = false;
    clearTimeout(deadline);
    sockets.delete(socket);
  });
}

function listen(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = tcp().createServer({}, onConnection);
    s.on('error', error => reject(error));
    s.listen({ port, host: '0.0.0.0' }, () => resolve(s));
  });
}

async function lanAddress(port: number): Promise<string | null> {
  try {
    const ip = await getIpAddress();
    if (!ip || ip === '0.0.0.0' || ip === '127.0.0.1' || ip.includes(':')) return null;
    return `${ip}:${port}`;
  } catch {
    return null;
  }
}

/** True when the port is taken by another app, the one failure another port can fix. */
function portTaken(error: unknown): boolean {
  return /EADDRINUSE|address already in use|bind failed/i.test(String((error as Error)?.message ?? error));
}

async function start(): Promise<void> {
  if (server) return;
  store().set({ status: 'starting', error: null });
  try {
    tcp();
  } catch (error) {
    logger.warn(`[GATEWAY] socket module missing: ${String(error)}`);
    store().set({ status: 'failed', error: t('The Gateway could not start on this phone.') });
    return;
  }
  let bound: Server | null = null;
  let port = GATEWAY_DEFAULT_PORT;
  let lastError: unknown = null;
  for (let i = 0; i < PORT_TRIES && !bound; i++) {
    try {
      bound = await listen(GATEWAY_DEFAULT_PORT + i);
      port = GATEWAY_DEFAULT_PORT + i;
    } catch (error) {
      lastError = error;
      if (!portTaken(error)) break;
    }
  }
  if (!bound) {
    logger.warn(`[GATEWAY] could not listen: ${String(lastError)}`);
    store().set({
      status: 'failed',
      error: portTaken(lastError)
        ? t('Another app is using the Gateway\'s network port. Close it, then turn the Gateway on again.')
        : t('The Gateway could not start on this phone.'),
    });
    return;
  }
  try {
    cachedKey = await phoneGatewayKey();
  } catch (error) {
    bound.close();
    logger.warn(`[GATEWAY] key unavailable: ${String(error)}`);
    store().set({ status: 'failed', error: t('The Gateway key could not be read from this phone\'s keychain.') });
    return;
  }
  server = bound;
  store().set({ status: 'on', port, address: await lanAddress(port), served: 0 });
  try {
    const snapshot = await holdBackgroundResidency('gateway');
    store().set({ background: snapshot.status === 'background' ? 'background' : 'foreground_only' });
  } catch {
    store().set({ background: 'foreground_only' });
  }
}

async function stop(): Promise<void> {
  const s = server;
  server = null;
  sockets.forEach(socket => socket.destroy());
  sockets.clear();
  s?.close();
  store().set({ status: 'off', address: null, error: null });
  await releaseBackgroundResidency('gateway').catch(() => undefined);
}

/** Starts and stops run one after another, so a fast off-on-off never leaves a listener behind. */
let lifecycle: Promise<void> = Promise.resolve();
function inOrder(step: () => Promise<void>): Promise<void> {
  const next = lifecycle.then(step);
  lifecycle = next.catch(() => undefined);
  return next;
}

/** The switch on the Gateway screen. Saved, so the Gateway comes back when the app does. */
export async function setPhoneGatewayEnabled(on: boolean): Promise<void> {
  store().set({ enabled: on });
  await AsyncStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  // The last switch wins: a start that runs after the person turned it off again does nothing.
  await inOrder(() => (store().enabled ? start() : stop()));
}

/** At app start: bring the Gateway back if the person left it on. */
export async function restorePhoneGateway(): Promise<void> {
  const on = (await AsyncStorage.getItem(ENABLED_KEY)) === '1';
  store().set({ enabled: on });
  if (on) await inOrder(() => (store().enabled ? start() : stop()));
}

/** Read the Wi-Fi address again, after the phone moved networks. */
export async function refreshPhoneGatewayAddress(): Promise<void> {
  if (!server) return;
  store().set({ address: await lanAddress(store().port) });
}
