/**
 * The engine filter: the person opens Models, opens the filters and picks an engine. The list keeps one row per
 * model and shows only those published for that engine, and a model opens on it.
 *
 * Real ModelsScreen, filters, search and the shared lookup. Fakes only at the device boundary: RAM, files, the
 * LiteRT and MLX native module, and Hugging Face (fetch).
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';

const madeFrom = (base: string, ...tags: string[]) => [...tags, `base_model:${base}`, `base_model:quantized:${base}`];
const file = (rfilename: string, size: number) => ({ rfilename, size, lfs: { size, sha256: 'a'.repeat(64) } });
const REPOS = [
  { id: 'unsloth/Qwen3.5-2B-GGUF', tags: madeFrom('Qwen/Qwen3.5-2B', 'gguf'), siblings: [file('Qwen3.5-2B-Q4_K_M.gguf', 1.3 * GB)] },
  { id: 'unsloth/Orca-Test-2B-GGUF', tags: madeFrom('orca/Orca-Test-2B', 'gguf'), siblings: [file('Orca-Test-2B-Q4_K_M.gguf', 1.3 * GB)] },
  { id: 'litert-community/Qwen3.5-2B', tags: madeFrom('Qwen/Qwen3.5-2B', 'litert-lm'), siblings: [file('Qwen3.5-2B_int8.litertlm', 2 * GB)] },
];

function installHuggingFace(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.pathname === '/api/models') {
      const tags = url.searchParams.getAll('filter');
      const words = (url.searchParams.get('search') ?? '').toLowerCase();
      return reply(REPOS.filter(repo => tags.every(tag => repo.tags.includes(tag)) && repo.id.toLowerCase().includes(words)).map(repo => ({ ...repo, downloads: 10 })));
    }
    const tree = /^\/api\/models\/(.+)\/tree\//.exec(url.pathname)?.[1];
    const repo = REPOS.find(r => r.id === (tree ?? url.pathname.replace('/api/models/', '')));
    if (tree) return reply((repo?.siblings ?? []).map(s => ({ type: 'file', path: s.rfilename, size: s.size, lfs: { oid: s.lfs.sha256, size: s.size } })));
    return repo ? reply({ ...repo, author: repo.id.split('/')[0] }) : reply({}, false);
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

describe('Engine filter on the Models screen', () => {
  let restoreFetch: () => void = () => {};
  afterEach(() => restoreFetch());

  it('lists only the models with that engine, and opens them on it', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 9 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
    await AsyncStorage.clear();
    await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const models = render(React.createElement(ModelsScreen));
    const list = () => within(models.getByTestId('models-list'));

    fireEvent.changeText(await waitFor(() => models.getByTestId('search-input')), '2B');
    await waitFor(() => expect(list().getByText(/Orca/)).toBeTruthy(), { timeout: 4000 });
    expect(list().getByText('Qwen 3.5 2B')).toBeTruthy();

    fireEvent.press(models.getByTestId('text-filter-toggle'));
    fireEvent.press(await waitFor(() => models.getByTestId('filter-pill-engine')));
    // An Android phone has no MLX, so it is not offered.
    expect(models.queryByTestId('engine-filter-mlx')).toBeNull();
    fireEvent.press(models.getByTestId('engine-filter-litert'));

    await waitFor(() => expect(models.queryByText(/Orca/)).toBeNull());
    fireEvent.press(await waitFor(() => list().getByText('Qwen 3.5 2B')));
    await waitFor(() => expect(models.getByTestId('engine-option-litert').props.accessibilityState.selected).toBe(true));
  });
});
