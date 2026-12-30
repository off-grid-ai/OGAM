import { installNativeBoundary, requireRTL, GB } from '../../harness/nativeBoundary';

// A finished download used to become the chat model by itself, before the user answered its "is ready"
// pop-up: Later still switched the model, and a reply in flight had its model changed under it (found on
// an emulator, 2026-12-20). The new model becomes the chat model only on "Chat now".
const modelId = 'ibm-granite/granite-4.0-micro-GGUF';
const fileName = 'granite-4.0-micro-Q4_K_M.gguf';
const fileBytes = 1.5 * GB;
const current = {
  id: 'qwen/current-Q4_K_M.gguf', name: 'Current model', author: 'qwen', fileName: 'current-Q4_K_M.gguf',
  filePath: '/docs/models/current-Q4_K_M.gguf', fileSize: 1 * GB, quantization: 'Q4_K_M', downloadedAt: '2026-12-01T00:00:00Z',
};

async function finishADownload() {
  const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
  boundary.fs!.setFreeBytes(64 * GB);
  boundary.fs!.seedFile(current.filePath, current.fileSize);
  global.fetch = (async (input: unknown) => {
    const url = String(input);
    const body = url.includes(`/api/models/${modelId}?blobs=true`)
      ? { id: modelId, siblings: [{ rfilename: fileName, size: fileBytes }] }
      : url.includes('search=granite')
        ? [{ id: modelId, author: 'ibm-granite', downloads: 1000, likes: 20, tags: ['gguf'] }]
        : [];
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  const React = require('react');
  const rtl = requireRTL();
  const { useAppStore } = require('../../../src/stores');
  const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
  const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
  registerCoreDownloadProviders();
  // You already chat with a model you picked.
  useAppStore.setState({ downloadedModels: [current], activeModelId: current.id, lastTextModelId: current.id });

  const screen = rtl.render(React.createElement(ModelsScreen, {}));
  rtl.fireEvent.changeText(screen.getByTestId('search-input'), 'granite');
  rtl.fireEvent(screen.getByTestId('search-input'), 'submitEditing');
  await rtl.waitFor(() => expect(screen.getByText('Granite 4.0 micro')).toBeTruthy());
  rtl.fireEvent.press(screen.getByText('Granite 4.0 micro'));
  await rtl.waitFor(() => expect(screen.getByTestId('file-card-0-download')).toBeTruthy());
  rtl.fireEvent.press(screen.getByTestId('file-card-0-download'));
  await rtl.waitFor(() => expect(boundary.download!.active()).toHaveLength(1));
  const job = boundary.download!.active()[0];
  await rtl.act(async () => {
    boundary.fs!.seedFile(`/docs/models/${job.fileName}`, fileBytes);
    boundary.download!.events.emit('DownloadComplete', {
      downloadId: job.downloadId, fileName: job.fileName, modelId: job.modelId,
      bytesDownloaded: fileBytes, totalBytes: fileBytes, status: 'completed', localUri: `/docs/models/${job.fileName}`,
    });
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
  });
  await rtl.waitFor(() => expect(screen.getByText('Granite 4.0 micro is ready')).toBeTruthy());
  return { rtl, screen, useAppStore };
}

describe('a finished download and the model you chat with', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('stays your chat model while the ready pop-up is open, and after Later', async () => {
    const { rtl, screen, useAppStore } = await finishADownload();
    // The download is on the phone, and your model is still the one you picked.
    expect(useAppStore.getState().downloadedModels.some((m: { fileName: string }) => m.fileName === fileName)).toBe(true);
    expect(useAppStore.getState().activeModelId).toBe(current.id);

    rtl.fireEvent.press(screen.getByLabelText('Later'));
    await rtl.waitFor(() => expect(screen.queryByText('Granite 4.0 micro is ready')).toBeNull());
    expect(useAppStore.getState().activeModelId).toBe(current.id);
    screen.unmount();
  });

  it('becomes your chat model when you tap Chat now', async () => {
    const { rtl, screen, useAppStore } = await finishADownload();
    rtl.fireEvent.press(screen.getByLabelText('Chat now'));
    await rtl.waitFor(() => expect(useAppStore.getState().activeModelId).not.toBe(current.id));
    const active = useAppStore.getState().downloadedModels.find((m: { id: string }) => m.id === useAppStore.getState().activeModelId);
    expect(active?.fileName).toBe(fileName);
    screen.unmount();
  });

  it('Cancel takes the download away quietly, with no "Download Failed"', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
    boundary.fs!.setFreeBytes(64 * GB);
    global.fetch = (async (input: unknown) => {
      const url = String(input);
      const body = url.includes(`/api/models/${modelId}?blobs=true`)
        ? { id: modelId, siblings: [{ rfilename: fileName, size: fileBytes }] }
        : url.includes('search=granite')
          ? [{ id: modelId, author: 'ibm-granite', downloads: 1000, likes: 20, tags: ['gguf'] }]
          : [];
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as typeof fetch;
    const React = require('react');
    const rtl = requireRTL();
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    registerCoreDownloadProviders();
    const screen = rtl.render(React.createElement(ModelsScreen, {}));
    rtl.fireEvent.changeText(screen.getByTestId('search-input'), 'granite');
    rtl.fireEvent(screen.getByTestId('search-input'), 'submitEditing');
    await rtl.waitFor(() => expect(screen.getByText('Granite 4.0 micro')).toBeTruthy());
    rtl.fireEvent.press(screen.getByText('Granite 4.0 micro'));
    await rtl.waitFor(() => expect(screen.getByTestId('file-card-0-download')).toBeTruthy());
    rtl.fireEvent.press(screen.getByTestId('file-card-0-download'));
    await rtl.waitFor(() => expect(boundary.download!.active()).toHaveLength(1));

    await rtl.act(async () => { rtl.fireEvent.press(screen.getByLabelText('Cancel download')); });
    // A confirm step, when the screen asks one, is answered yes.
    const confirm = screen.queryByLabelText('Yes') ?? screen.queryByLabelText('Cancel download?') ?? screen.queryByLabelText('Stop download');
    if (confirm) await rtl.act(async () => { rtl.fireEvent.press(confirm); });
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); });

    await rtl.waitFor(() => expect(boundary.download!.active()).toHaveLength(0));
    expect(screen.queryByText('Download Failed')).toBeNull();
    expect(screen.queryByText(/cancelled/i)).toBeNull();
    screen.unmount();
  });

  it('Cancel of one of two running downloads takes it away quietly, and the other keeps going', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 8 * GB } });
    boundary.fs!.setFreeBytes(64 * GB);
    global.fetch = (async (input: unknown) => {
      const url = String(input);
      const body = url.includes(`/api/models/${modelId}?blobs=true`)
        ? { id: modelId, siblings: [{ rfilename: fileName, size: fileBytes }, { rfilename: 'granite-4.0-micro-Q8_0.gguf', size: 2 * GB }] }
        : url.includes('search=granite')
          ? [{ id: modelId, author: 'ibm-granite', downloads: 1000, likes: 20, tags: ['gguf'] }]
          : [];
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as typeof fetch;
    const React = require('react');
    const rtl = requireRTL();
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { ModelsScreen } = require('../../../src/screens/ModelsScreen');
    registerCoreDownloadProviders();
    const screen = rtl.render(React.createElement(ModelsScreen, {}));
    rtl.fireEvent.changeText(screen.getByTestId('search-input'), 'granite');
    rtl.fireEvent(screen.getByTestId('search-input'), 'submitEditing');
    await rtl.waitFor(() => expect(screen.getByText('Granite 4.0 micro')).toBeTruthy());
    rtl.fireEvent.press(screen.getByText('Granite 4.0 micro'));
    await rtl.waitFor(() => expect(screen.getByTestId('file-card-0-download')).toBeTruthy());
    // Found on a 4 GB emulator (2026-12-20): two sizes downloading, Cancel on one opened "Download Failed".
    rtl.fireEvent.press(screen.getByTestId('all-files-toggle'));
    await rtl.waitFor(() => expect(screen.getByTestId('file-card-1-download')).toBeTruthy());
    rtl.fireEvent.press(screen.getByTestId('file-card-0-download'));
    rtl.fireEvent.press(screen.getByTestId('file-card-1-download'));
    await rtl.waitFor(() => expect(boundary.download!.active()).toHaveLength(2));

    await rtl.act(async () => { rtl.fireEvent.press(screen.getAllByLabelText('Cancel download')[1]); });
    // A confirm step, when the screen asks one, is answered yes.
    const confirm = screen.queryByLabelText('Yes') ?? screen.queryByLabelText('Cancel download?') ?? screen.queryByLabelText('Stop download');
    if (confirm) await rtl.act(async () => { rtl.fireEvent.press(confirm); });
    await rtl.act(async () => { await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); });

    await rtl.waitFor(() => expect(boundary.download!.active()).toHaveLength(1));
    expect(screen.queryByText('Download Failed')).toBeNull();
    expect(screen.queryByText(/cancelled/i)).toBeNull();
    screen.unmount();
  });
});
