/**
 * A phone whose GPU driver does not open but whose NPU does: with the CPU chosen, chat still loads and answers.
 *
 * Seen in the public 0.0.136 on a OnePlus 10T (Test Lab, 26 Dec 2026, 2 of 2): CPU chosen, the NPU library
 * crashed in op_get_rows, and "Text model loading timed out after 120s". The load named no device, so
 * llama.cpp chose the NPU by itself. Real ChatScreen and model load; only the llama.rn leaf is faked.
 */
import { setupChatScreen } from '../../harness/chatHarness';

// Real navigation: the app's own NavigationContainer and routes (chatHarness navigation: 'real').
jest.unmock('@react-navigation/native');

it('chat answers on the CPU where the phone has an NPU and no GPU driver', async () => {
  const h = await setupChatScreen({
    navigation: 'real',
    engine: 'llama',
    platform: 'android',
    deferInitialLoad: true,
    deviceHardware: 'qcom',
    socModel: 'SM8475',
  });
  h.boundary.llama!.scriptNoGpuDriver();
  h.render();
  await h.send('What is the capital of France?', { text: 'Paris.' });
  await h.rtl.waitFor(() => expect(h.view!.queryByText(/Paris\./)).not.toBeNull());
  expect(h.view!.queryByText(/timed out/)).toBeNull();
});
