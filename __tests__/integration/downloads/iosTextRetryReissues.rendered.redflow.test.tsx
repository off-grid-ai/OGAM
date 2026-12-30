/**
 * Rendered red-flow (iOS) — text-download RETRY on the REAL Download Manager. Two device findings
 * (2026-07-15), both fixed in textProvider.retry / restartIosTextDownload:
 *
 *   (a) NO-OP: an app-kill mid-download left a failed card whose STORE entry had lost its
 *       downloadId. retry() bailed on `if (!entry?.downloadId) return` BEFORE the iOS re-issue
 *       path, so downloadModelBackground never fired — every tap was a silent no-op (the device
 *       log showed ~40 retry dispatches and 0 re-downloads). iOS re-issues from scratch and never
 *       needs the old id, so the guard is now Android-only.
 *
 *   (b) FEEDBACK: after retry, an item queued behind the 3-download cap kept showing "failed" with
 *       no signal it was actually queued. iOS retry now marks the entry pending immediately.
 *
 * Mounts the real DownloadManagerScreen over the download-native fake; the jest RN preset reports
 * Platform.OS = 'ios', so retry() takes the iOS (re-issue) branch. Seeding the store directly is the
 * one sanctioned shortcut: the failed/no-downloadId row is a rehydrated-after-app-kill leaf, not a
 * state a user reaches by tapping this session.
 */
import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';

const MB = 1024 ** 2;
const failedTextEntry = (over: Record<string, unknown> = {}) => ({
  modelKey: 'author/model.gguf',
  downloadId: 'dl-main',
  modelId: 'author/model',
  fileName: 'model.gguf',
  quantization: 'Q4_K_M',
  modelType: 'text' as const,
  status: 'failed' as const,
  bytesDownloaded: 100 * MB,
  totalBytes: 1000 * MB,
  combinedTotalBytes: 1000 * MB,
  progress: 0.1,
  createdAt: 1,
  errorMessage: 'The network connection was lost.',
  ...over,
});

/** The phone reports the transfer failed, as its downloader does. */
async function failOnPhone(boundary: ReturnType<typeof installNativeBoundary>, downloadId: string): Promise<void> {
  boundary.download!.events.emit('DownloadError', { downloadId, status: 'failed', reason: 'The network connection was lost.' });
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('iOS text retry (rendered, red-flow)', () => {
  it('re-issues the download on retry even when the store entry lost its downloadId (app-kill)', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 8 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
     
    const React = require('react');
    const { render, waitFor, fireEvent } = requireRTL();
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { DownloadManagerScreen } = require('../../../src/screens/DownloadManagerScreen');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
     
    // The service routes retry() to the owning provider — register it (app boot does this; a bare
    // screen render does not, which is why retry was silently REFUSED: not found).
    registerCoreDownloadProviders();

    // The rehydrated app-kill state: a failed text card whose downloadId is gone.
    useDownloadStore.getState().add(failedTextEntry({ downloadId: '' }));

    const view = render(React.createElement(DownloadManagerScreen, {}));
    await waitFor(() => { expect(view.queryAllByText(/model/).length).toBeGreaterThan(0); });

    // Pre-condition: nothing is downloading at the native boundary yet (so a false green can't hide).
    expect(boundary.download!.active().length).toBe(0);

    fireEvent.press(view.getByTestId('failed-retry-button'));

    // The retry RE-ISSUES the download: a fresh native transfer now exists at the boundary.
    // RED before the fix: retry() bailed on the missing downloadId → 0 native starts → this never
    // becomes non-empty.
    await waitFor(() => { expect(boundary.download!.active().length).toBeGreaterThan(0); });
  });

  it('marks a retried download as no-longer-failed immediately (queued feedback)', async () => {
    installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 8 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
     
    const React = require('react');
    const { render, waitFor, fireEvent } = requireRTL();
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { DownloadManagerScreen } = require('../../../src/screens/DownloadManagerScreen');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
     
    // The service routes retry() to the owning provider — register it (app boot does this; a bare
    // screen render does not, which is why retry was silently REFUSED: not found).
    registerCoreDownloadProviders();

    useDownloadStore.getState().add(failedTextEntry({ downloadId: 'dl-main' }));

    const view = render(React.createElement(DownloadManagerScreen, {}));
    // The failed card renders with a "N failed" count on the Download Manager header.
    await waitFor(() => { expect(view.queryByTestId('dm-active-failed-count')).not.toBeNull(); });

    fireEvent.press(view.getByTestId('failed-retry-button'));

    // After retry the item leaves the failed state (queued/pending) so the user sees it is working
    // again, instead of a card that still reads "failed". RED before the feedback fix: iOS retry set
    // no status, so the card stayed failed until native events that never arrive here.
    await waitFor(() => { expect(view.queryByTestId('dm-active-failed-count')).toBeNull(); });
  });

  it('retries a LiteRT build from its own repo, not from the id the builds share', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
    const React = require('react');
    const { render, waitFor, fireEvent } = requireRTL();
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { DownloadManagerScreen } = require('../../../src/screens/DownloadManagerScreen');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { LITERT_PARENT_ID } = require('../../../src/services/curatedLiteRTRegistry');
    registerCoreDownloadProviders();
    const fileName = 'gemma-4-E4B-it.litertlm';
    useDownloadStore.getState().add(failedTextEntry({ modelKey: `${LITERT_PARENT_ID}/${fileName}`, modelId: LITERT_PARENT_ID, fileName }));

    const view = render(React.createElement(DownloadManagerScreen, {}));
    fireEvent.press(await waitFor(() => view.getByTestId('failed-retry-button')));

    await waitFor(() => expect(boundary.download!.module.startDownload).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining('/litert-community/gemma-4-E4B-it-litert-lm/') })));
  });

  it('retries a file from the exact address it was first asked from (a pinned revision, a folder in the repo)', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { modelDownloadService } = require('../../../src/services/modelDownloadService');
    const { startModelDownload } = require('../../../src/services/startModelDownload');
    registerCoreDownloadProviders();
    const url = 'https://huggingface.co/org/repo/resolve/abc123/Q8_0/m-Q8_0.gguf';
    await startModelDownload('org/repo', { name: 'm-Q8_0.gguf', size: 1024, quantization: 'Q8_0', downloadUrl: url });
    const start = boundary.download!.module.startDownload;
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ url }));

    const row = Object.values(useDownloadStore.getState().downloads)[0] as any;
    await failOnPhone(boundary, row.downloadId);
    start.mockClear();
    await modelDownloadService.retry(`text:${row.modelKey}`);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ url }));
  });

  it('a fresh download after a failed pinned one retries from its own address, not the pinned one', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { modelDownloadService } = require('../../../src/services/modelDownloadService');
    const { startModelDownload } = require('../../../src/services/startModelDownload');
    registerCoreDownloadProviders();
    const base = 'https://huggingface.co/org/repo/resolve/';
    const start = boundary.download!.module.startDownload;
    for (const revision of ['abc123', 'main']) {
      await startModelDownload('org/repo', { name: 'm-Q8_0.gguf', size: 1024, quantization: 'Q8_0', downloadUrl: `${base}${revision}/m-Q8_0.gguf` });
      expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ url: `${base}${revision}/m-Q8_0.gguf` }));
      const row = Object.values(useDownloadStore.getState().downloads)[0] as any;
      await failOnPhone(boundary, row.downloadId);
      expect((Object.values(useDownloadStore.getState().downloads)[0] as any).status).toBe('failed');
    }
    start.mockClear();
    const row = Object.values(useDownloadStore.getState().downloads)[0] as any;
    await modelDownloadService.retry(`text:${row.modelKey}`);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ url: `${base}main/m-Q8_0.gguf` }));
  });

  it('retries the vision projector with the model in the same session (the queued row had no details of it)', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { modelDownloadService } = require('../../../src/services/modelDownloadService');
    const { startModelDownload } = require('../../../src/services/startModelDownload');
    registerCoreDownloadProviders();
    const projector = 'https://huggingface.co/org/repo/resolve/main/mmproj-m-F16.gguf';
    await startModelDownload('org/repo', {
      name: 'm-Q8_0.gguf', size: 1024, quantization: 'Q8_0', downloadUrl: 'https://huggingface.co/org/repo/resolve/main/m-Q8_0.gguf',
      mmProjFile: { name: 'mmproj-m-F16.gguf', size: 512, downloadUrl: projector },
    });
    const start = boundary.download!.module.startDownload;
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ url: projector }));

    const row = Object.values(useDownloadStore.getState().downloads)[0] as any;
    await failOnPhone(boundary, row.downloadId);
    start.mockClear();
    await modelDownloadService.retry(`text:${row.modelKey}`);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ url: projector }));
  });

  it('keeps the projector with the model over several retries once it is on the phone, and a kept one too', async () => {
    const boundary = installNativeBoundary({ download: true, fs: true, ram: { platform: 'ios', totalBytes: 12 * 1024 ** 3, availBytes: 6 * 1024 ** 3 } });
    const { useDownloadStore } = require('../../../src/stores/downloadStore');
    const { registerCoreDownloadProviders } = require('../../../src/services/modelDownloadService/registerProviders');
    const { modelDownloadService } = require('../../../src/services/modelDownloadService');
    const { modelManager } = require('../../../src/services/modelManager');
    const { mmProjLocalName } = require('../../../src/services/modelManager/download');
    const { startModelDownload } = require('../../../src/services/startModelDownload');
    registerCoreDownloadProviders();
    boundary.fs!.seedFile(`${modelManager.getModelsDirectory()}/${mmProjLocalName('m-Q8_0.gguf', 'mmproj-m-F16.gguf')}`, 512);
    await startModelDownload('org/repo', {
      name: 'm-Q8_0.gguf', size: 1024, quantization: 'Q8_0', downloadUrl: 'https://huggingface.co/org/repo/resolve/main/m-Q8_0.gguf',
      mmProjFile: { name: 'mmproj-m-F16.gguf', size: 512, downloadUrl: 'https://huggingface.co/org/repo/resolve/main/mmproj-m-F16.gguf' },
      keptProjectorFileName: 'kept-mmproj.gguf',
    });
    const row = () => Object.values(useDownloadStore.getState().downloads)[0] as any;
    for (let i = 0; i < 2; i++) {
      await failOnPhone(boundary, row().downloadId);
      await modelDownloadService.retry(`text:${row().modelKey}`);
      expect(JSON.parse(row().metadataJson)).toMatchObject({
        mmProjDownloadUrl: 'https://huggingface.co/org/repo/resolve/main/mmproj-m-F16.gguf', keptProjectorFileName: 'kept-mmproj.gguf',
      });
    }
  });
});
