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
import { activeModelService } from './activeModelService';
import { holdBackgroundResidency, releaseBackgroundResidency } from './backgroundResidency';
import { useAppStore } from '../stores';
import { usePhoneGatewayStore } from '../stores/phoneGatewayStore';
import type { Message } from '../types';
import { parseModelOutput } from '../utils/messageContent';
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

async function answerChat(socket: Socket, request: GatewayHttpRequest, isOpen: () => boolean): Promise<void> {
  const chat = readGatewayChatRequest(request.body);
  if (!chat.ok) return reply(socket, 400, gatewayError(chat.error));
  const modelId = useAppStore.getState().activeModelId;
  if (!llmService.isModelLoaded() && !modelId) {
    return reply(socket, 503, gatewayError(t('No text model is chosen on this phone yet.'), 'model_not_ready'));
  }
  if (llmService.isCurrentlyGenerating()) {
    return reply(socket, 503, gatewayError(t('This phone is answering something else. Try again in a moment.'), 'busy'));
  }
  try {
    if (!llmService.isModelLoaded() && modelId) await activeModelService.loadTextModel(modelId);
    await llmService.prepareConversationBoundary(CONVERSATION);
  } catch (error) {
    logger.warn(`[GATEWAY] model not ready: ${String(error)}`);
    return reply(socket, 503, gatewayError(t('The model on this phone could not be loaded.'), 'model_not_ready'));
  }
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
    let reasoningRaw = '';
    const raw = await llmService.generateResponse(messages, {
      maxTokens: chat.maxTokens,
      onComplete: result => { reasoningRaw = result.reasoningContent ?? ''; },
    });
    // The same split the chat screen makes: no raw <think> tags or control tokens leave the phone.
    const out = parseModelOutput(raw, reasoningRaw);
    return reply(socket, 200, gatewayChatCompletion({ ...meta, content: out.answer, reasoning: out.reasoning ?? '', finishReason: 'stop' }));
  }
  send(socket, GATEWAY_SSE_HEAD);
  send(socket, gatewaySseEvent(gatewayChatChunk({ ...meta, delta: { role: 'assistant' } })));
  // Parse what has streamed so far each time and send only what is new, so tags split over
  // tokens never leak and the answer matches what the chat screen would show.
  let rawContent = '';
  let rawReasoning = '';
  let sentAnswer = '';
  let sentReasoning = '';
  const newPart = (full: string, sent: string): string => (full.startsWith(sent) ? full.slice(sent.length) : '');
  await llmService.generateResponse(messages, {
    maxTokens: chat.maxTokens,
    onStream: token => {
      if (!isOpen()) {
        llmService.stopGeneration().catch(() => undefined);
        return;
      }
      rawContent += token.content ?? '';
      rawReasoning += token.reasoningContent ?? '';
      const out = parseModelOutput(rawContent, rawReasoning || null);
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
    },
  });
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
  sockets.add(socket);
  let received = new Uint8Array(0);
  let handled = false;
  let open = true;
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

async function start(): Promise<void> {
  if (server) return;
  store().set({ status: 'starting', error: null });
  let lastError: unknown = null;
  for (let i = 0; i < PORT_TRIES && !server; i++) {
    try {
      server = await listen(GATEWAY_DEFAULT_PORT + i);
      const port = GATEWAY_DEFAULT_PORT + i;
      cachedKey = await phoneGatewayKey();
      store().set({ status: 'on', port, address: await lanAddress(port), served: 0 });
    } catch (error) {
      lastError = error;
    }
  }
  if (!server) {
    logger.warn(`[GATEWAY] could not listen: ${String(lastError)}`);
    store().set({ status: 'failed', error: t('Another app is using the Gateway\'s network port. Close it, then turn the Gateway on again.') });
    return;
  }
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

/** The switch on the Gateway screen. Saved, so the Gateway comes back when the app does. */
export async function setPhoneGatewayEnabled(on: boolean): Promise<void> {
  store().set({ enabled: on });
  await AsyncStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  if (on) await start();
  else await stop();
}

/** At app start: bring the Gateway back if the person left it on. */
export async function restorePhoneGateway(): Promise<void> {
  const on = (await AsyncStorage.getItem(ENABLED_KEY)) === '1';
  store().set({ enabled: on });
  if (on) await start();
}

/** Read the Wi-Fi address again, after the phone moved networks. */
export async function refreshPhoneGatewayAddress(): Promise<void> {
  if (!server) return;
  store().set({ address: await lanAddress(store().port) });
}
