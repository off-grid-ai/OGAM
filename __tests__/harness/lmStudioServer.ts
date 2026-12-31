/**
 * An LM Studio server with just-in-time loading on, at the fetch boundary: /v1/models lists every model on
 * the computer, /api/v1/models says which are loaded, and a chat request for a model that is not loaded
 * loads it (docs: lmstudio.ai/docs/developer/core/ttl-and-auto-evict). It records what it had to load.
 */
export interface LmStudioModel {
  key: string;
  loaded?: boolean;
  thinks?: boolean;
  /** What `capabilities.reasoning.allowed_options` declares; left out, the server does not say. */
  reasoning?: string[];
  context?: number;
}

export function installLmStudio(models: LmStudioModel[]) {
  const original = global.fetch;
  const state = {
    /** Models a request made the server load, in order. */
    loads: [] as string[],
    /** The computer is busy: its details endpoint and chat do not answer. */
    busy: false,
    restore: () => {
      global.fetch = original;
    },
  };
  const reply = (status: number, body: unknown): Response =>
    ({
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    } as unknown as Response);
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/models')) {
      if (state.busy) throw new Error('Aborted');
      return reply(200, {
        models: models.map(m => ({
          type: 'llm',
          key: m.key,
          max_context_length: m.context ?? 32768,
          loaded_instances: m.loaded
            ? [{ id: m.key, config: { context_length: m.context ?? 32768 } }]
            : [],
          capabilities: {
            vision: false,
            trained_for_tool_use: false,
            ...(m.reasoning
              ? { reasoning: { allowed_options: m.reasoning, default: m.reasoning[0] } }
              : {}),
          },
        })),
      });
    }
    if (url.endsWith('/v1/models'))
      return reply(200, {
        object: 'list',
        data: models.map(m => ({ id: m.key, object: 'model', owned_by: 'lmstudio' })),
      });
    if (url.endsWith('/v1/chat/completions')) {
      if (state.busy) throw new Error('Aborted');
      const model = models.find(m => m.key === JSON.parse(String(init?.body)).model);
      if (model && !model.loaded) {
        state.loads.push(model.key);
        model.loaded = true;
      }
      const delta = model?.thinks ? { reasoning_content: 'Hm' } : { content: 'Hi' };
      return reply(200, `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    }
    return reply(404, {});
  }) as typeof global.fetch;
  return state;
}
