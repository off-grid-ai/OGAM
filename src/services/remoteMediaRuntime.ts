import { remoteServerManager } from './remoteServerManager';
import type { RemoteMediaModelIds, RemoteServer } from '../types';
import { REMOTE_FETCH_REDIRECT_POLICY, remoteAuthorizationHeaders } from './remoteTransportPolicy';
import { remoteHttpErrorMessage } from './httpClient';
import { OverridableMemoryError } from './modelLoadErrors';
import logger from '../utils/logger';
import { onAbort } from '../utils/abortSignal';

export interface RemoteImageResult {
  base64?: string;
  url?: string;
}

export interface RemoteVoiceResult {
  audio: ArrayBuffer;
  contentType: string;
}

export interface RemoteMediaRequestOptions {
  signal?: AbortSignal;
  override?: boolean;
  onImageProgress?: (step: number, total: number) => void;
}

export function endpoint(server: RemoteServer, path: string): string {
  let base = server.endpoint;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}${base.endsWith('/v1') && path.startsWith('/v1/') ? path.slice(3) : path}`;
}

/** HTTP refusals and completed Desktop jobs use the same memory-override contract. */
function throwRemoteError(detail: string, message: string): never {
  const marker = 'OFFGRID_IMAGE_MEMORY_LIMIT:';
  let code: unknown;
  try {
    const body = JSON.parse(detail) as { error?: { code?: unknown }; code?: unknown };
    code = body.error?.code ?? body.code;
  } catch { /* Plain-text failures can still carry the memory marker. */ }
  if (code === 'OFFGRID_IMAGE_MEMORY_LIMIT' || message.includes(marker)) {
    throw Object.assign(new OverridableMemoryError(message.replace(marker, '').trim()), { remote: true });
  }
  throw new Error(message);
}

/** One authenticated call to a paired server. Pro media clients (video) reuse it. */
export async function request<T>(
  input: {
    server: RemoteServer;
    path: string;
    init: RequestInit;
    signal?: AbortSignal;
  },
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  const { server, path, init, signal } = input;
  const controller = new AbortController();
  // Calls to a paired server have no deadline, so Stop must close the request at once: a server that
  // never answers would otherwise hold the phone.
  const unlinkAbort = onAbort(signal, () => controller.abort());
  try {
    const apiKey = await remoteServerManager.getApiKey(server.id);
    if (controller.signal.aborted) throw new Error('Remote request cancelled');
    const response = await fetch(endpoint(server, path), {
      ...init,
      headers: {
        Accept: 'application/json',
        ...init.headers,
        ...remoteAuthorizationHeaders(server.endpoint, apiKey),
      },
      signal: controller.signal,
      redirect: REMOTE_FETCH_REDIRECT_POLICY,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      // A refused key read "User not found." on the film screen (OpenRouter, 17 Nov): say what it is and
      // where to fix it. A 403 can also be a good key without access to this model: keep the server's reason.
      const message = response.status === 401
        ? `${server.name} did not accept its key. Check it in Settings › Connections › Remote servers.`
        : response.status === 403
          ? `${remoteHttpErrorMessage(detail, response.status).replace(/[.!]?\s*$/, '.')} The key may lack access to this model; check it in Settings › Connections › Remote servers.`
          : remoteHttpErrorMessage(detail, response.status);
      throwRemoteError(detail, message);
    }
    // Keep caller cancellation attached until the response body is
    // consumed. A successful header is not a completed image/audio transfer.
    return await consume(response);
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Remote request cancelled');
    throw error;
  } finally {
    unlinkAbort();
  }
}

/**
 * Ask Desktop to cancel one image job. Sent, never awaited: a Desktop that stopped answering must not
 * hold the phone after Stop.
 */
function cancelDesktopImageJob(server: RemoteServer, requestId: string): void {
  request({
    server,
    path: `/v1/requests/${encodeURIComponent(requestId)}`,
    init: { method: 'DELETE' },
  }, response => response.json() as Promise<{ cancelled: boolean; status: string }>)
    .then(state => {
      if (!state.cancelled) {
        logger.log('[RemoteImage] Desktop request was not cancelled:', requestId, state.status);
      }
    })
    .catch(error => logger.warn('[RemoteImage] could not confirm Desktop cancellation:', error));
}

/**
 * Desktop's job ID is how its job is cancelled, so the submission is not closed on Stop. The person is
 * released at once instead, and a job ID that arrives after Stop is cancelled then.
 */
function untilStopped<T extends { request_id?: string }>(
  server: RemoteServer,
  submission: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let stopped = false;
    const unlink = onAbort(signal, () => {
      stopped = true;
      reject(new Error('Remote request cancelled'));
    });
    submission.then(
      payload => {
        unlink();
        if (!stopped) resolve(payload);
        else if (payload.request_id) cancelDesktopImageJob(server, payload.request_id);
      },
      error => {
        unlink();
        if (!stopped) reject(error);
      },
    );
  });
}

export function requiredModel(
  server: RemoteServer,
  kind: keyof RemoteMediaModelIds,
): string {
  const model = server.mediaModels?.[kind]?.trim();
  if (!model) throw new Error(`No remote ${kind} model is configured`);
  return model;
}

/** Thin OpenAI-compatible adapters. The server record owns every endpoint and model choice. */
export const remoteMediaRuntime = {
  async generateImage(
    server: RemoteServer,
    input: { prompt: string; size?: string },
    options: RemoteMediaRequestOptions = {},
  ): Promise<RemoteImageResult> {
    const openRouter = new URL(server.endpoint).hostname === 'openrouter.ai';
    const desktop = server.modelManagement === 'offgrid-desktop-v1';
    type ImagePayload = { data?: Array<{ b64_json?: string; url?: string }> };
    if (options.signal?.aborted) throw new Error('Remote request cancelled');
    const submission = request(
      {
        server,
        // OpenRouter's Images API serves every image model it lists. Its chat endpoint refuses the
        // pure image models (Qwen Image, FLUX, Seedream), so it is not used for images.
        path: openRouter ? '/v1/images' : '/v1/images/generations',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            openRouter
              ? {
                  model: requiredModel(server, 'image'),
                  prompt: input.prompt,
                  // A ratio, not pixels: OpenRouter refuses a pixel size the model does not offer.
                  aspect_ratio: '1:1',
                  n: 1,
                }
              : {
                  model: requiredModel(server, 'image'),
                  prompt: input.prompt,
                  size: input.size ?? '1024x1024',
                  response_format: 'b64_json',
                  ...(desktop ? { async: true } : {}),
                  ...(options.override
                    ? { allow_unsafe_memory_override: true }
                    : {}),
                },
          ),
        },
        signal: desktop ? undefined : options.signal,
      },
      response =>
        response.json() as Promise<ImagePayload & { request_id?: string }>,
    );
    const payload = desktop ? await untilStopped(server, submission, options.signal) : await submission;
    let result: ImagePayload = payload;
    if (desktop && payload.request_id) {
      const requestId = payload.request_id;
      let cancelled = false;
      const cancelDesktopRequest = () => {
        if (cancelled) return;
        cancelled = true;
        cancelDesktopImageJob(server, requestId);
      };
      const unlinkCancel = onAbort(options.signal, cancelDesktopRequest);
      try {
        while (true) {
          if (options.signal?.aborted) throw new Error('Remote request cancelled');
          const state = await request({
            server,
            path: `/v1/requests/${encodeURIComponent(payload.request_id)}`,
            init: { method: 'GET' },
            signal: options.signal,
          }, response => response.json() as Promise<{
            status: string;
            result?: ImagePayload;
            error?: { message?: string; code?: string };
            progress?: { step: number; total: number };
          }>);
          if (state.progress) options.onImageProgress?.(state.progress.step, state.progress.total);
          if (options.signal?.aborted) throw new Error('Remote request cancelled');
          if (state.status === 'completed') {
            result = state.result ?? {};
            break;
          }
          if (state.status === 'failed') {
            throwRemoteError(JSON.stringify(state), state.error?.message ?? 'Remote image generation failed');
          }
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              options.signal?.removeEventListener('abort', abort);
              resolve();
            }, 1000);
            const abort = () => {
              clearTimeout(timer);
              reject(new Error('Remote request cancelled'));
            };
            options.signal?.addEventListener('abort', abort, { once: true });
          });
        }
      } finally {
        unlinkCancel();
      }
    }
    const image = result.data?.[0];
    const imageUrl = image?.url;
    if (!image?.b64_json && !imageUrl) throw new Error('Remote server returned no image');
    return { base64: image?.b64_json, url: imageUrl };
  },

  /** Vectors for `inputs`, in order, from the server's search model. */
  async embed(
    server: RemoteServer,
    input: { model: string; inputs: string[] },
    options: RemoteMediaRequestOptions = {},
  ): Promise<number[][]> {
    const payload = await request({
      server,
      path: '/v1/embeddings',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: input.model, input: input.inputs }),
      },
      signal: options.signal,
    }, response => response.json() as Promise<{ data?: { index?: unknown; embedding?: unknown }[] }>);
    const rows = Array.isArray(payload.data) ? payload.data : [];
    // Every position starts empty, so a row the server left out is a gap the check below sees.
    const vectors: (number[] | null)[] = input.inputs.map(() => null);
    rows.forEach((row, position) => {
      const index = typeof row.index === 'number' ? row.index : position;
      if (Number.isInteger(index) && index >= 0 && index < vectors.length && Array.isArray(row.embedding)) {
        vectors[index] = row.embedding as number[];
      }
    });
    if (vectors.some(vector => !vector)) {
      throw new Error('The server did not return a vector for every text.');
    }
    return vectors as number[][];
  },

  async transcribe(
    server: RemoteServer,
    input: { fileUri: string; language?: string },
    options: RemoteMediaRequestOptions = {},
  ): Promise<string> {
    const body = new FormData();
    body.append('model', requiredModel(server, 'transcription'));
    if (input.language) body.append('language', input.language);
    body.append('file', {
      uri: input.fileUri,
      name: 'recording.wav',
      type: 'audio/wav',
    } as unknown as Blob);
    const payload = await request({
      server,
      path: '/v1/audio/transcriptions',
      init: { method: 'POST', body },
      signal: options.signal,
    }, response => response.json() as Promise<{ text?: unknown }>);
    if (typeof payload.text !== 'string') {
      throw new TypeError('Remote server returned no transcript');
    }
    return payload.text.trim();
  },

  async synthesizeVoice(
    server: RemoteServer,
    input: { text: string; voice?: string },
    options: RemoteMediaRequestOptions = {},
  ): Promise<RemoteVoiceResult> {
    const openRouter = new URL(server.endpoint).hostname === 'openrouter.ai';
    const voice =
      input.voice ||
      (openRouter
        ? (await remoteMediaRuntime.listVoices(server, options))[0]
        : undefined);
    if (openRouter && !voice)
      throw new Error('This remote model has no available speakers.');
    return request(
      {
        server,
        path: '/v1/audio/speech',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: requiredModel(server, 'voice'),
            input: input.text,
            ...(voice ? { voice } : {}),
            ...(openRouter ? { response_format: 'mp3' } : {}),
          }),
        },
        signal: options.signal,
      },
      async response => ({
        audio: await response.arrayBuffer(),
        contentType: response.headers.get('content-type') ?? 'audio/mpeg',
      }),
    );
  },

  async listVoices(
    server: RemoteServer,
    options: RemoteMediaRequestOptions = {},
  ): Promise<string[]> {
    try {
      const modelId = requiredModel(server, 'voice');
      const catalog = await request({
        server,
        path: '/v1/models?output_modalities=speech',
        init: { method: 'GET' },
        signal: options.signal,
      }, response => response.json() as Promise<{
        data?: Array<{ id?: string; supported_voices?: unknown; voices?: unknown }>;
      }>);
      const model = catalog.data?.find(entry => entry.id === modelId);
      const listed = model?.supported_voices ?? model?.voices;
      if (Array.isArray(listed)) {
        return listed.filter((voice): voice is string => typeof voice === 'string');
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
    }
    const payload = await request({
      server,
      path: '/v1/audio/voices',
      init: { method: 'GET' },
      signal: options.signal,
    }, response => response.json() as Promise<{ voices?: unknown }>);
    return Array.isArray(payload.voices)
      ? payload.voices.filter(
          (voice): voice is string => typeof voice === 'string',
        )
      : [];
  },
};
