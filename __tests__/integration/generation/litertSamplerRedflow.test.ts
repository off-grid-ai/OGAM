/**
 * A temperature changed in the middle of a chat reaches the model on the next message.
 *
 * Real: liteRTService, OGAI-E's SDK. Faked: the native module.
 */
import { launchGeneration } from '../../harness/generationDevice';

const SYSTEM = 'You are helpful.';

it('answers the next message at the new temperature', async () => {
  const device = await launchGeneration({ engine: 'litert' });
  const { liteRTService, boundary } = device;
  boundary.litert.scriptTurn({ content: 'ok' });
  const ask = async (text: string, temperature: number, history: unknown[]) => {
    await liteRTService.prepareConversation('conv-1', SYSTEM, { samplerConfig: { temperature, topK: 40, topP: 0.9 }, history });
    await liteRTService.generateRaw(text);
  };
  await ask('one', 0.2, []);
  await ask('two', 1.5, [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'ok' }]);

  const opened = boundary.litert.calls.resetConversation.filter(([system]) => system === SYSTEM);
  expect(opened.map(([, temperature]) => temperature)).toEqual([0.2, 1.5]);
});
