/**
 * A model's page says what the model is like before anyone downloads it: how much it helps, beside ChatGPT, and what
 * each way of running it gets you. A changed model names its original; one we have not tried makes no promises.
 *
 * Real ModelsScreen, search, words and lookup. Fakes only at the device boundary: RAM, files, the LiteRT native
 * module, and Hugging Face (fetch).
 */
import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';

const madeFrom = (base: string, ...tags: string[]) => [...tags, `base_model:${base}`, `base_model:quantized:${base}`];
const file = (rfilename: string, size: number) => ({ rfilename, size, lfs: { size, sha256: 'a'.repeat(64) } });
const REPOS = [
  { id: 'unsloth/Qwen3.5-2B-GGUF', tags: madeFrom('Qwen/Qwen3.5-2B', 'gguf'), siblings: [file('Qwen3.5-2B-Q4_K_M.gguf', 1.3 * GB), file('Qwen3.5-2B-Q8_0.gguf', 2.4 * GB)] },
  { id: 'someone/Tale-2B-GGUF', tags: ['gguf', 'base_model:Qwen/Qwen3.5-2B', 'base_model:finetune:Qwen/Qwen3.5-2B'], siblings: [file('Tale-2B-Q4_K_M.gguf', 1.3 * GB)] },
  { id: 'someone/Brand-New-2B-GGUF', tags: ['gguf'], siblings: [file('Brand-New-2B-Q4_K_M.gguf', 1.3 * GB)] },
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

describe("A model's page in plain words", () => {
  let restoreFetch: () => void = () => {};
  afterEach(() => restoreFetch());

  async function openModel(name: string) {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 9 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
    await AsyncStorage.clear();
    await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const models = render(React.createElement(ModelsScreen));
    fireEvent.changeText(await waitFor(() => models.getByTestId('search-input')), '2B');
    fireEvent.press(await waitFor(() => within(models.getByTestId('models-list')).getByText(name), { timeout: 4000 }));
    const story = await waitFor(() => models.getByTestId('model-story'));
    return { models, story: within(story), fireEvent, waitFor };
  }

  it('says how much a model helps, and what each way of running it gets you', async () => {
    const { models, story, fireEvent, waitFor } = await openModel('Qwen 3.5 2B');
    const { HELPER_WORDS } = require('@offgrid/models');
    expect(story.getByText(HELPER_WORDS.everyday.name)).toBeTruthy();
    expect(story.getByText(HELPER_WORDS.everyday.versus)).toBeTruthy();
    // The smaller one says so. Nobody timed this phone, so nothing claims to be the fastest.
    const llama = await waitFor(() => models.getByTestId('engine-option-llama'));
    await waitFor(() => expect(models.getByTestId('engine-option-litert')).toBeTruthy());
    expect(llama.props.accessibilityLabel).toContain('Smallest');
    expect(models.queryByText(/Fastest/)).toBeNull();
    // One download to start with; the other sizes are one tap away.
    expect(models.getAllByTestId(/^file-card-\d+$/)).toHaveLength(1);
    fireEvent.press(models.getByTestId('all-files-toggle'));
    expect(models.getAllByTestId(/^file-card-\d+$/).length).toBeGreaterThan(1);
  });

  it('names the original of a changed model', async () => {
    const { story } = await openModel('Tale 2B');
    expect(story.getByText(/Qwen 3\.5 2B/)).toBeTruthy();
  });

  it('makes no promise about a model we have not tried', async () => {
    const { story } = await openModel('Brand New 2B');
    const { HELPER_WORDS } = require('@offgrid/models');
    for (const words of Object.values(HELPER_WORDS) as { name: string }[]) expect(story.queryByText(words.name)).toBeNull();
    expect(story.queryByText(/ChatGPT|Good for/)).toBeNull();
  });

  it('puts the smartest first, or only the ones that read photos, in one tap', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 9 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor } = requireRTL();
    const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
    await AsyncStorage.clear();
    await require('../../../src/services/hardware').hardwareService.getDeviceInfo();
    const { modelSmarts, CATALOG } = require('@offgrid/models');
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    const models = render(React.createElement(ModelsScreen));
    const picks = await waitFor(() => models.getByTestId('device-picks'));
    expect(picks).toBeTruthy();
    const first = () => models.getByTestId('model-card-0').props.accessibilityLabel as string;
    const smartsOf = (name: string) => Math.max(...CATALOG.filter((e: { name: string }) => e.name === name).map((e: { id: string }) => modelSmarts(e.id) ?? -1));

    fireEvent.press(models.getByTestId('quick-filter-smartest'));
    // The picks join the list, so the smartest one is never missing from it.
    await waitFor(() => expect(models.queryByTestId('device-picks')).toBeNull());
    const smartest = smartsOf(first());
    expect(smartest).toBeGreaterThan(smartsOf('Qwen 3.5 2B'));

    fireEvent.press(models.getByTestId('quick-filter-photos'));
    await waitFor(() => expect(models.queryByText('MiniCPM5 2B')).toBeNull());
    expect(models.getByText('Qwen 3.5 2B')).toBeTruthy();

    fireEvent.press(models.getByTestId('quick-filter-all'));
    await waitFor(() => expect(models.getByTestId('device-picks')).toBeTruthy());
  });
});
