/**
 * RENDERED — a LiteRT model refused for memory says how far off the phone is.
 *
 * DEVICE GROUND TRUTH (Pixel 9, 12 GB, Android 17, 2026-11-02): Gemma 4 E2B LiteRT (2.41 GB file, ~3.6 GB
 * estimated) was refused with about 1.6 GB free. The sheet said only "Not enough free memory", with no way
 * to tell whether closing an app would be enough. It now quotes the need and what the phone can spare.
 *
 * Real: the chat screen, the turn path, activeModelService, residency, the stores. Faked: the LiteRT
 * native module, the filesystem, RAM.
 */
import { setupChatScreen, renderedThread } from '../../harness/chatHarness';
import { GB, MB } from '../../harness/nativeBoundary';

jest.unmock('@react-navigation/native');

describe('LiteRT memory refusal', () => {
  it('quotes the need and what the phone can spare on the first send, the need being larger', async () => {
    const h = await setupChatScreen({
      navigation: 'real',
      engine: 'litert',
      modelFileSizeBytes: 2.41 * GB,
      ram: { platform: 'android', totalBytes: 12 * GB, availBytes: 1.6 * GB },
      deferInitialLoad: true,
    });
    h.render();
    const view = h.view!;
    expect(view.queryByText('Insufficient Memory')).toBeNull();

    h.boundary.litert.scriptTurn({ content: 'Paris.' });
    await h.tapSend('What is the capital of France?');

    await h.rtl.waitFor(() => expect(view.queryByText('Insufficient Memory')).not.toBeNull(), { timeout: 20000 });
    const body = String(view.getByText(/needs about [\d.]+ GB and the phone can spare [\d.]+ GB right now/).props.children);
    const [, need, spare] = /needs about ([\d.]+) GB and the phone can spare ([\d.]+) GB/.exec(body)!;
    expect(Number(need)).toBeGreaterThan(Number(spare));
    expect(view.queryByText('Load Anyway')).not.toBeNull();
    expect(renderedThread(view).filter(line => line.startsWith('assistant:'))).toEqual([]);
  }, 45000);

  // iPhone 17 Pro Max, 30 Dec 2026: Gemma 4 E4B was refused at "about 7.5 GB" with 4.5 GB to spare. It peaks at 1.5 GB.
  it('answers on an iPhone, where the weights stay in the file, instead of refusing', async () => {
    const h = await setupChatScreen({
      navigation: 'real',
      engine: 'litert',
      platform: 'ios',
      modelFileSizeBytes: 3659530240,
      ram: { platform: 'ios', totalBytes: 11.4 * GB, availBytes: 3.8 * GB },
      deferInitialLoad: true,
    });
    h.render();
    const view = h.view!;
    h.boundary.litert.scriptTurn({ content: 'Paris.' });
    await h.tapSend('What is the capital of France?');
    await h.rtl.waitFor(() => expect(renderedThread(view).some(line => line.includes('Paris.'))).toBe(true), { timeout: 20000 });
    expect(view.queryByText('Insufficient Memory')).toBeNull();
  }, 45000);

  // OnePlus Nord 5 (SM8635, 12 GB), 30 Dec 2026: the speed test had put the other engine on the NPU, Gemma 4
  // E4B's need rose from 5.1 to 7.5 GB, and a model that takes 4.8 GB was refused with 6.4 GB free.
  it('is not refused because the other engine is set to the NPU', async () => {
    const h = await setupChatScreen({
      navigation: 'real',
      engine: 'litert',
      modelFileSizeBytes: 3.41 * GB,
      ram: { platform: 'android', totalBytes: 11297 * MB, availBytes: 6591 * MB },
      deferInitialLoad: true,
    });
    require('../../../src/stores').useAppStore.getState().updateSettings({ inferenceBackend: 'htp' });
    h.render();

    h.boundary.litert.scriptTurn({ content: 'Paris.' });
    await h.tapSend('What is the capital of France?');

    await h.rtl.waitFor(() => expect(renderedThread(h.view!).join(' ')).toContain('Paris.'), { timeout: 20000 });
    expect(h.view!.queryByText('Insufficient Memory')).toBeNull();
  }, 45000);
});
