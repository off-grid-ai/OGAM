/**
 * Models opens with Fast, Balanced and Best for this phone, on every tab.
 *
 * The person opens Models and sees three picks for their phone at the top: on Text from the shared
 * catalog, on Image one card per image model (its variants are one model, named in plain words), on
 * Speech the multilingual Whisper sizes. One tap on a Text pick downloads the catalog's file; when it
 * finishes the pick is the active chat model and offers "Chat now". A smaller phone shows only the
 * picks that run well on it. A search answers from the catalog first, then Hugging Face, and a model
 * in both appears once. A model's detail offers its sizes in words, with every file behind All files.
 *
 * Real ModelsScreen, HomeScreen + model picker, devicePicks / shared picking rule, startModelDownload,
 * background download service, stores. Fakes only at the device boundary: the RAM sensor, the native
 * download module, the file system, and Hugging Face (fetch).
 */
import { installNativeBoundary, requireRTL, GB, MB } from '../../harness/nativeBoundary';

type FetchRoute = (url: URL) => unknown | undefined;

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

/** Hugging Face as the app reads it: the routes a test names, an empty answer for the rest. */
function installHuggingFace(route: FetchRoute = () => undefined): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const body = route(url);
    if (body !== undefined) return json(body);
    if (url.pathname.startsWith('/api/models/') && !url.pathname.includes('/tree/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/models/'.length));
      return json({ id, author: id.split('/')[0], downloads: 0, likes: 0, tags: ['gguf'], siblings: [] });
    }
    return json([]);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** The text the screen shows, in reading order. */
function screenText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node) return '';
  if (Array.isArray(node)) return node.map(screenText).join('\n');
  return screenText((node as { children?: unknown }).children);
}

/** What the app does at launch (App.tsx reads the device once); the RAM it reads is the boundary's. */
async function launchReadsDevice() {
  const { hardwareService } = require('../../../src/services/hardware');
  await hardwareService.getDeviceInfo();
}

async function clearStorage() {
  const AsyncStorage =
    require('@react-native-async-storage/async-storage').default ??
    require('@react-native-async-storage/async-storage');
  await AsyncStorage.clear();
  await launchReadsDevice();
}

describe('Fast, Balanced and Best on the Models screen', () => {
  let restoreFetch: () => void = () => {};
  afterEach(() => restoreFetch());

  it('a 12 GB phone gets three chat picks; one tap downloads the Fast one and makes it the chat model', async () => {
    const boundary = installNativeBoundary({
      download: true,
      fs: true,
      ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB },
    });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within, act } = requireRTL();
    await clearStorage();
    const { CATALOG } = require('@offgrid/models');
    const fastEntry = CATALOG.find((e: { name: string }) => e.name === 'Qwen 3.5 2B');
    const primary = fastEntry.files.find((f: { role?: string }) => f.role === 'primary');
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    await waitFor(() => expect(models.getByTestId('device-picks')).toBeTruthy());
    expect(within(models.getByTestId('device-picks')).getByText('For this phone')).toBeTruthy();
    // Ranked by the public test score among models that run well here, whoever made them. This engine
    // does not say its build, so models that need a newer one are left out; replaced ones always are. Every pick
    // sees photos, so a text-only model is never one, whatever its score.
    expect(within(models.getByTestId('pick-fast')).getByText('Qwen 3.5 2B')).toBeTruthy();
    expect(within(models.getByTestId('pick-balanced')).getByText('Gemma 4 E4B')).toBeTruthy();
    expect(within(models.getByTestId('pick-best')).getByText('Qwen 3.5 4B')).toBeTruthy();
    expect(models.queryByText('Qwen3-VL 2B')).toBeNull();
    // A model that is not picked stays in the list below, not in the picks.
    expect(within(models.getByTestId('device-picks')).queryByText('Qwen 3.5 0.8B')).toBeNull();
    expect(models.getByText('Qwen 3.5 0.8B')).toBeTruthy();
    // The old RAM banner is gone.
    expect(models.queryByText(/RAM — models up to/)).toBeNull();
    // The page opens on the picks: the Consumer AI Index sits on Home only.
    expect(models.queryByTestId('consumer-index')).toBeNull();

    // BEFORE: nothing downloading, the Fast pick offers a download and no "Chat now".
    expect(boundary.download!.active()).toHaveLength(0);
    expect(models.queryByTestId('pick-fast-next')).toBeNull();
    expect(models.getByTestId('pick-fast-download').props.accessibilityLabel).toBe('Download Qwen 3.5 2B');

    // Tapping the tile itself opens that model's page, where its sizes are; back returns to the picks.
    fireEvent.press(models.getByTestId('pick-balanced-open'));
    await waitFor(() => expect(models.getByTestId('model-detail-screen')).toBeTruthy());
    expect(models.getByText('Gemma 4 E4B')).toBeTruthy();
    fireEvent.press(models.getByLabelText('Back'));
    await waitFor(() => expect(models.getByTestId('device-picks')).toBeTruthy());

    fireEvent.press(models.getByTestId('pick-fast-download'));

    // The native download is the catalog's weights for that model.
    await waitFor(() =>
      expect(boundary.download!.active().map(r => r.fileName)).toContain(primary.name),
    );
    // While it downloads, the pick's card shows its progress instead of the download button.
    await waitFor(() => expect(models.queryByTestId('pick-fast-download')).toBeNull());

    // The device finishes every file it was asked for (weights and the vision projector).
    for (let round = 0; round < 3 && boundary.download!.active().length > 0; round++) {
      const rows = boundary.download!.active();
      await act(async () => {
        for (const row of rows) {
          const size = row.fileName === primary.name ? primary.sizeBytes : 800 * MB;
          boundary.fs!.seedFile(`/docs/models/${row.fileName}`, size);
          boundary.download!.events.emit('DownloadComplete', {
            downloadId: row.downloadId,
            fileName: row.fileName,
            modelId: row.modelId,
            bytesDownloaded: size,
            totalBytes: size,
            status: 'completed',
            localUri: `/docs/models/${row.fileName}`,
          });
        }
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }

    // AFTER: the Fast pick is the active one and offers "Chat now"; no download offer is left.
    await waitFor(() => expect(models.getByTestId('pick-fast-next').props.accessibilityLabel).toBe('Chat now'));
    expect(models.queryByTestId('pick-fast-download')).toBeNull();
    expect(models.queryByTestId('pick-fast-progress')).toBeNull();
    // The other picks are untouched.
    expect(models.getByTestId('pick-balanced-download')).toBeTruthy();
    models.unmount();

    // The chat model picker shows it as the selected chat model.
    const navigation = { navigate: () => {}, goBack: () => {}, setOptions: () => {}, addListener: () => () => {} };
    const { HomeScreen } = require('../../../src/screens/HomeScreen');
    const home = render(React.createElement(HomeScreen, { navigation }));
    await waitFor(() => expect(home.getByTestId('model-summary-text').props.accessibilityState).toEqual({ selected: true }));
    fireEvent.press(home.getByTestId('model-summary-text-open'));
    await waitFor(() => expect(home.getByText('TEXT MODEL')).toBeTruthy());
    // The picker's only local model is the one the pick downloaded, and it is the selected one.
    // (Its row is found by the downloaded file, not its name: the picker names it from the file,
    // "Qwen3-VL-2B-Instruct", not the catalog name the pick showed; reported as a product finding.)
    const row = await waitFor(() => home.getByTestId(`text-model-row-${fastEntry.id}/${primary.name}`));
    expect(row.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
  });

  it('a 4 GB phone shows only the picks that run well on it', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 4 * GB, availBytes: 2 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, waitFor, within } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    await waitFor(() => expect(models.getByTestId('device-picks')).toBeTruthy());
    // Android runs well up to 52% of RAM (ddaa6c1): 2.1 GB here, so two small models that see photos qualify.
    expect(within(models.getByTestId('pick-balanced')).getByText('Qwen 3.5 0.8B')).toBeTruthy();
    expect(within(models.getByTestId('pick-best')).getByText('Qwen 3.5 2B')).toBeTruthy();
    expect(models.queryByTestId('pick-fast')).toBeNull();
    expect(within(models.getByTestId('device-picks')).queryByText('MiniCPM5 2B')).toBeNull();
    // None of the 12 GB phone's larger picks is offered to this phone.
    expect(within(models.getByTestId('device-picks')).queryByText('K2 Horizon 7B')).toBeNull();
    expect(within(models.getByTestId('device-picks')).queryByText('Qwen 3.5 4B')).toBeNull();
  });

  it('a pick already here in another size, or for another engine, is used and never downloaded again', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'android', totalBytes: 4 * GB, availBytes: 2 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    await clearStorage();
    const { createDownloadedModel } = require('../../utils/factories');
    const { useAppStore } = require('../../../src/stores');
    const { saveModelsList } = require('../../../src/services/modelManager/storage');
    const liteRT = createDownloadedModel({
      id: 'litert-community/Qwen3.5-0.8B-LiteRT/model.litertlm', name: 'Qwen3.5-0.8B-LiteRT', author: 'litert-community',
      fileName: 'model.litertlm', filePath: '/docs/models/model.litertlm', fileSize: 920 * MB, engine: 'litert',
    });
    const smaller = createDownloadedModel({
      id: 'unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q2_K.gguf', name: 'Qwen3.5-2B-Q2_K', author: 'unsloth',
      fileName: 'Qwen3.5-2B-Q2_K.gguf', filePath: '/docs/models/Qwen3.5-2B-Q2_K.gguf', fileSize: 800 * MB, engine: 'llama',
    });
    for (const model of [liteRT, smaller]) boundary.fs!.seedFile(model.filePath, model.fileSize);
    await saveModelsList([liteRT, smaller]);
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    const use = await waitFor(() => models.getByTestId('pick-balanced-select'));
    // Each tile gives the size of the copy that is here, and offers it.
    expect(within(models.getByTestId('pick-balanced')).getByText('920 MB')).toBeTruthy();
    expect(within(models.getByTestId('pick-best')).getByText('800 MB')).toBeTruthy();
    expect(models.getByTestId('pick-best-select')).toBeTruthy();
    fireEvent.press(use);
    await waitFor(() => expect(models.getByTestId('pick-balanced-next')).toBeTruthy());
    expect(useAppStore.getState().activeModelId).toBe(liteRT.id);
    expect(boundary.download!.active()).toHaveLength(0);
  });

  it('a half download is not a model you have: its pick offers the whole download, and so does its page', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 8 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    await clearStorage();
    const { devicePicks } = require('../../../src/services/devicePicks');
    const { saveModelsList } = require('../../../src/services/modelManager/storage');
    const { createDownloadedModel } = require('../../utils/factories');
    const best = devicePicks(12).find((pick: { slot: string }) => pick.slot === 'best');
    const half = createDownloadedModel({
      id: `${best.model.id}/${best.file.name}`, name: best.model.name, author: 'unsloth',
      fileName: best.file.name, filePath: `/docs/models/${best.file.name}`, fileSize: 65 * MB, engine: 'llama',
    });
    boundary.fs!.seedFile(half.filePath, half.fileSize);
    await saveModelsList([half]);
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    await waitFor(() => expect(require('../../../src/stores').useAppStore.getState().downloadedModels).toHaveLength(1));
    const tile = within(await waitFor(() => models.getByTestId('pick-best')));
    expect(tile.queryByText('65 MB')).toBeNull();
    expect(models.queryByTestId('pick-best-select')).toBeNull();
    fireEvent.press(models.getByTestId('pick-best-download'));
    // The whole file comes down again, not the 65 MB taken for done.
    await waitFor(() => expect(boundary.download!.active().map(row => row.fileName)).toContain(best.file.name));
  });

  it('Image: two variants of one model are one pick, named in plain words', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 8 * GB } });
    const repo = 'apple/coreml-stable-diffusion-2-1-base-palettized';
    restoreFetch = installHuggingFace(url =>
      url.pathname === `/api/models/${repo}/tree/main`
        ? [
          { type: 'file', path: 'coreml-stable-diffusion-2-1-base-palettized_split_einsum_v2_compiled.zip', size: 134, lfs: { oid: 'a', size: 1200 * MB, pointerSize: 134 } },
          { type: 'file', path: 'coreml-stable-diffusion-2-1-base-palettized_original_compiled.zip', size: 134, lfs: { oid: 'b', size: 1100 * MB, pointerSize: 134 } },
        ]
        : undefined,
    );
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    // BEFORE: the Text tab shows no image picks.
    expect(models.queryByTestId('image-picks')).toBeNull();
    fireEvent.press(models.getByText('Image'));

    const picks = await waitFor(() => models.getByTestId('image-picks'));
    // The picks show the model once, by its family name, with no variant or Core ML suffix ...
    expect(within(picks).getAllByText('SD 2.1 Palettized')).toHaveLength(1);
    expect(within(picks).queryByText(/Low RAM|Core ML/)).toBeNull();
    // ... and the list below does not repeat it in any variant: the pick stands for them all.
    expect(models.getAllByText('SD 2.1 Palettized')).toHaveLength(1);
    expect(models.queryByText('SD 2.1 Palettized (Low RAM)')).toBeNull();
    expect(models.queryByText(/\(Core ML\)/)).toBeNull();
  });

  it('Speech: the two with a public score lead, and the quick one fills the last place', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    expect(models.queryByTestId('speech-picks')).toBeNull();
    fireEvent.press(models.getByTestId('transcription-models-tab'));

    await waitFor(() => expect(models.getByTestId('speech-picks')).toBeTruthy());
    expect(within(models.getByTestId('pick-fast')).getByText('Tiny')).toBeTruthy();
    expect(within(models.getByTestId('pick-balanced')).getByText('Large v3 Turbo')).toBeTruthy();
    expect(within(models.getByTestId('pick-best')).getByText('Large v3')).toBeTruthy();
    expect(models.getByTestId('pick-fast-download')).toBeTruthy();
    // The list below leaves out exactly the picked models: the multilingual Tiny, Large v3 Turbo and
    // Large v3 are not repeated, while the English-only Tiny (a different model, named English), Small and Medium stay.
    expect(models.getAllByText('Tiny')).toHaveLength(1);
    expect(models.getAllByText('Tiny English')).toHaveLength(1);
    expect(models.getAllByText('Small')).toHaveLength(1);
    expect(models.getAllByText('Small English')).toHaveLength(1);
    expect(models.getAllByText('Large v3')).toHaveLength(1);
    expect(models.getAllByText('Large v3 Turbo')).toHaveLength(1);
    expect(models.getAllByText('Medium')).toHaveLength(1);
    expect(models.getAllByText('Medium English')).toHaveLength(1);
    expect(models.queryByText('Fast, 99 languages')).toBeNull();
    expect(models.getByText('Fast, English only')).toBeTruthy();
  });
});

describe('Text search answers from the catalog first', () => {
  let restoreFetch: () => void = () => {};
  afterEach(() => restoreFetch());

  it('lists a catalog Qwen model before a Hugging Face-only one, and a model in both once', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
    const hfOnly = 'someone/Qwen-Only-On-HF-GGUF';
    const inBoth = 'unsloth/Qwen3.5-2B-GGUF';
    restoreFetch = installHuggingFace(url =>
      url.pathname === '/api/models'
        ? [inBoth, hfOnly].map(id => ({ id, author: id.split('/')[0], downloads: 10, likes: 0, tags: ['gguf'], siblings: [] }))
        : undefined,
    );
    const React = require('react');
    const { render, fireEvent, waitFor } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    const search = models.getByPlaceholderText('Search models');
    fireEvent.changeText(search, 'qwen');
    fireEvent(search, 'submitEditing');

    await waitFor(() => expect(models.getByText('Qwen Only On HF')).toBeTruthy());
    // The catalog model shows once, by its catalog name; its Hugging Face twin is not repeated.
    expect(models.getAllByText('Qwen 3.5 2B')).toHaveLength(1);
    expect(models.queryByText('Qwen3.5-2B-GGUF')).toBeNull();
    // Catalog first: the catalog Qwen is above the Hugging Face-only result in the list.
    const lines = screenText(models.toJSON()).split('\n');
    expect(lines.indexOf('Qwen 3.5 2B')).toBeGreaterThan(-1);
    expect(lines.indexOf('Qwen 3.5 2B')).toBeLessThan(lines.indexOf('Qwen Only On HF'));
    // A catalog model too big for the phone is left out.
    expect(models.queryByText('Qwen 3.8 27B')).toBeNull();
  });

  it('a search result says what matters: its active size and its other uploads', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
    const moe = 'unsloth/Tiny-MoE-8B-A1B-GGUF';
    restoreFetch = installHuggingFace(url =>
      url.pathname === '/api/models'
        ? [moe, 'bartowski/Tiny-MoE-8B-A1B-GGUF']
          .map(id => ({ id, author: id.split('/')[0], downloads: 10, likes: 0, tags: ['gguf'], siblings: [] }))
        : undefined,
    );
    const React = require('react');
    const { render, fireEvent, waitFor } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    const search = models.getByPlaceholderText('Search models');
    fireEvent.changeText(search, 'tiny-moe');
    fireEvent(search, 'submitEditing');

    await waitFor(() => expect(models.getAllByText('Tiny MoE 8B A1B')).toHaveLength(1));
    const text = screenText(models.toJSON());
    // Its speed shows as a badge: a mixture-of-experts model that runs like a 1B.
    expect(models.getByLabelText('Mixture of experts: runs like a 1B model')).toBeTruthy();
    expect(text).toMatch(/Fast for its size/);
    expect(text).toMatch(/\+1 upload\b/);
  });

  it('a model with a published MTP head says its replies are faster, and one without does not', async () => {
    // 16 GB: Gemma 4 E4B (6 GB with its projector) loads and is not one of the picks.
    installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: 16 * GB, availBytes: 12 * GB } });
    restoreFetch = installHuggingFace();
    const React = require('react');
    const { render, waitFor, within } = requireRTL();
    await launchReadsDevice();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));

    const gemma = await waitFor(() => models.getByLabelText('Gemma 4 E4B'));
    expect(within(gemma).getByText(/Faster replies/)).toBeTruthy();
    const plain = models.getByLabelText('MiniCPM5 2B');
    expect(within(plain).queryByText(/Faster replies/)).toBeNull();
  });
});

describe("A model's detail offers its sizes in words", () => {
  let restoreFetch: () => void = () => {};
  afterEach(() => restoreFetch());

  it('starts with the recommended size, keeps every other one a tap away, and shows no file name anywhere', async () => {
    installNativeBoundary({ fs: true, ram: { platform: 'ios', totalBytes: 12 * GB, availBytes: 8 * GB } });
    const MODEL_ID = 'someone/Sizes-Demo-7B-GGUF';
    const files = [
      ['sizes-demo-q2_k.gguf', 1000],
      ['sizes-demo-q3_k_m.gguf', 1500],
      ['sizes-demo-q4_k_m.gguf', 2000],
      ['sizes-demo-q5_k_m.gguf', 2500],
      ['sizes-demo-q8_0.gguf', 4000],
    ] as const;
    restoreFetch = installHuggingFace(url => {
      // A model's files come from its listing with blob sizes (`?blobs=true`), as Hugging Face serves it.
      if (url.pathname === `/api/models/${MODEL_ID}` && url.searchParams.get('blobs') === 'true') {
        return {
          id: MODEL_ID, author: 'someone', downloads: 1, likes: 0, tags: ['gguf'],
          siblings: files.map(([rfilename, mb]) => ({ rfilename, size: mb * MB, lfs: { size: mb * MB } })),
        };
      }
      if (url.pathname === '/api/models') {
        return [{ id: MODEL_ID, author: 'someone', downloads: 1, likes: 0, tags: ['gguf'], siblings: [] }];
      }
      return undefined;
    });
    const React = require('react');
    const { render, fireEvent, waitFor, within } = requireRTL();
    await clearStorage();
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');

    const models = render(React.createElement(ModelsScreen));
    const search = models.getByPlaceholderText('Search models');
    fireEvent.changeText(search, 'Sizes Demo');
    fireEvent(search, 'submitEditing');
    fireEvent.press(await waitFor(() => models.getByText('Sizes Demo 7B')));

    await waitFor(() => expect(models.getByTestId('file-card-0')).toBeTruthy());
    expect(models.queryByText('Available Files')).toBeNull();
    expect(models.queryByText(/Choose a quantization/)).toBeNull();

    // One download to start with, in words.
    expect(within(models.getByTestId('file-card-0')).getByText('Recommended')).toBeTruthy();
    expect(models.queryByTestId('file-card-1')).toBeNull();
    expect(models.queryByText(/sizes-demo/i)).toBeNull();
    expect(models.queryByText(/Q4_K_M/)).toBeNull();

    // Every version this phone runs: three in words, then the rest. Bits name the others, and the format tells two of the same bits apart.
    fireEvent.press(models.getByTestId('all-files-toggle'));
    await waitFor(() => expect(models.getByTestId('file-card-4')).toBeTruthy());
    ['Small', 'Recommended', 'Higher quality'].forEach((word, i) =>
      expect(within(models.getByTestId(`file-card-${i}`)).getByText(word)).toBeTruthy());
    expect(within(models.getByTestId('file-card-3')).getByText('3-bit')).toBeTruthy();
    expect(within(models.getByTestId('file-card-4')).getByText('5-bit')).toBeTruthy();
    expect(models.getAllByText(/Q4_K_M/).length).toBeGreaterThan(0);
    expect(models.queryByText(/sizes-demo|\.gguf/i)).toBeNull();

    // The same button goes back to the one.
    fireEvent.press(models.getByTestId('all-files-toggle'));
    await waitFor(() => expect(models.queryByTestId('file-card-1')).toBeNull());
    expect(within(models.getByTestId('file-card-0')).getByText('Recommended')).toBeTruthy();
  });
});
