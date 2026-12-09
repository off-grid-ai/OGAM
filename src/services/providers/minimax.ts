/** MiniMax remote provider presets.
 *
 * MiniMax exposes OpenAI-compatible and Anthropic-compatible transports in
 * separate regional endpoints. Keeping the endpoints and model defaults in a
 * single registry lets callers present a provider choice without duplicating
 * routing facts throughout the remote-server UI.
 */
export const MINIMAX_ENDPOINTS = {
  global: {
    openai: 'https://api.minimax.io/v1',
    anthropic: 'https://api.minimax.io/anthropic',
  },
  china: {
    openai: 'https://api.minimaxi.com/v1',
    anthropic: 'https://api.minimaxi.com/anthropic',
  },
} as const;

export const MINIMAX_MODELS = [
  { id: 'MiniMax-M3.1-Flash', contextWindow: 1_000_000 },
  { id: 'MiniMax-M4', contextWindow: 1_000_000 },
  { id: 'MiniMax-M3', contextWindow: 1_000_000 },
] as const;

export const MINIMAX_DEFAULT_MODEL = MINIMAX_MODELS[0].id;

export const MINIMAX_OPENROUTER_MODELS = [
  'minimax/minimax-m3.1-flash:free',
  'minimax/minimax-m4',
  'minimax/minimax-m3',
] as const;

export function requiresMiniMaxAdaptiveThinking(modelId: string): boolean {
  return (
    modelId === 'MiniMax-M4' ||
    modelId === 'MiniMax-M3.1-Flash' ||
    modelId === 'minimax/minimax-m4' ||
    modelId === 'minimax/minimax-m3.1-flash:free'
  );
}

/** Filter ordinary text choices only; saved/custom model IDs are never rewritten. */
export function currentMiniMaxTextModels<T extends { id: string }>(
  endpoint: string,
  models: T[],
  ...selectedIds: (string | undefined)[]
): T[] {
  const direct = isMiniMaxEndpoint(endpoint);
  let gateway = false;
  try {
    gateway = new URL(endpoint).hostname === 'openrouter.ai';
  } catch {
    return models;
  }
  if (!direct && !gateway) return models;
  const ids: readonly string[] = direct
    ? MINIMAX_MODELS.map(model => model.id)
    : MINIMAX_OPENROUTER_MODELS;
  const prefix = direct ? 'MiniMax-' : 'minimax/';
  const current = models.filter(model => ids.includes(model.id));
  current.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  let next = 0;
  const recommended = models
    .filter(model => !model.id.startsWith(prefix) || ids.includes(model.id))
    .map(model => ids.includes(model.id) ? current[next++] : model);
  // Keep capability records for a saved or explicitly selected legacy model.
  const selected = models.filter(model =>
    model.id.startsWith(prefix) && !ids.includes(model.id) && selectedIds.includes(model.id),
  );
  return [...recommended, ...selected];
}

export function isMiniMaxEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    // Only recognize the transport implemented by the remote provider. Other
    // paths (including saved Anthropic endpoints) remain explicit custom routes.
    return url.protocol === 'https:' &&
      (url.hostname === 'api.minimax.io' || url.hostname === 'api.minimax.cn' || url.hostname === 'api.minimaxi.com') &&
      ['', '/', '/v1', '/v1/'].includes(url.pathname);
  } catch {
    return false;
  }
}
