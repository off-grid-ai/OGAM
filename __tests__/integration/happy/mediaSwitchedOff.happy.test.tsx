/**
 * Images, Video and Assistant switched off in Settings › Features are gone from the chat box too.
 *
 * Real ChatScreen over the native boundary. Off, the composer's Image and Video rows and its
 * Assistant button are not there, and "draw a …" is answered in text: no picture is made.
 */
import { setupChatScreen } from '../../harness/chatHarness';

jest.unmock('@react-navigation/native');

type Feature = 'images' | 'video' | 'assistant';

describe('a feature switched off leaves the chat box', () => {
  it('drops a chosen image mode, hides the controls, and answers "draw a …" in text', async () => {
    const h = await setupChatScreen({ navigation: 'real', engine: 'litert', platform: 'ios' });
    h.render();
    await h.placeImageModel();
    expect(h.view!.queryByTestId('assistant-toggle')).not.toBeNull();
    await h.cycleImageMode(); // auto → ON
    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('image-mode-force-badge')).not.toBeNull(); });
    expect(h.view!.queryByTestId('quick-video-mode')).not.toBeNull();

    const { useAppStore } = require('../../../src/stores/appStore');
    h.rtl.act(() => {
      for (const id of ['images', 'video', 'assistant'] as Feature[]) useAppStore.getState().setFeatureSwitch(id, false);
    });

    await h.rtl.waitFor(() => { expect(h.view!.queryByTestId('quick-image-mode')).toBeNull(); });
    expect(h.view!.queryByTestId('quick-video-mode')).toBeNull();
    expect(h.view!.queryByTestId('assistant-toggle')).toBeNull();

    await h.send('draw a dragon', { content: 'A dragon is a mythical reptile.' });
    await h.rtl.waitFor(() => { expect(h.view!.queryByText(/A dragon is a mythical reptile\./)).not.toBeNull(); });
    expect(h.boundary.diffusion.calls.generateImage.length).toBe(0);
  });
});
