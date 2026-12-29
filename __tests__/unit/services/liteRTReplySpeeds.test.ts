/**
 * The speeds a LiteRT reply shows: the engine's own where it measured them, the clock otherwise, never 0
 * in place of a number either side has. Through the real service at the native boundary: a plain
 * reply, a reply with a tool call, a reply the engine did not measure, and a stopped reply.
 */
import { installNativeBoundary } from '../../harness/nativeBoundary';
import { liteRtReplySpeeds } from '../../../src/services/litert';

describe('liteRtReplySpeeds', () => {
  it('takes the engine figure where it has one', () => {
    expect(liteRtReplySpeeds({ ttft: 0.4, decodeTokensPerSecond: 25.7, prefillTokensPerSecond: 566 }, { ttft: 0.6, decodeTokensPerSecond: 21 }))
      .toEqual({ ttft: 0.4, decodeTokensPerSecond: 25.7, prefillTokensPerSecond: 566 });
  });
  it('falls back to the clock for a missing, zero or broken engine figure', () => {
    expect(liteRtReplySpeeds({ decodeTokensPerSecond: 0, prefillTokensPerSecond: Number.NaN }, { ttft: 0.6, decodeTokensPerSecond: 21 }))
      .toEqual({ ttft: 0.6, decodeTokensPerSecond: 21, prefillTokensPerSecond: 0 });
  });
});

const COUNT = '1, 2, 3, 4, 5';

async function reply(turn: Record<string, unknown>) {
  const boundary = installNativeBoundary();
  const { liteRTService } = require('../../../src/services/litert');
  await liteRTService.loadModel('/models/gemma-4-E2B-it.litertlm', 'gpu');
  boundary.litert.scriptTurn(turn);
  const onComplete = jest.fn();
  await liteRTService.sendMessage('count', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete, onError: jest.fn() });
  await new Promise(resolve => setTimeout(resolve, 20));
  return { onComplete, liteRTService, boundary };
}

describe('LiteRT reply speeds through the service', () => {
  it('shows the engine speeds on a plain reply', async () => {
    const { onComplete } = await reply({ content: COUNT, benchmark: { decodeTokensPerSecond: 25.7, prefillTokensPerSecond: 566, ttft: 0.4 } });
    expect(onComplete.mock.calls[0][2]).toEqual(expect.objectContaining({ decodeTokensPerSecond: 25.7, prefillTokensPerSecond: 566, ttft: 0.4 }));
  });

  it('shows the engine speeds on a reply that called a tool first', async () => {
    const { onComplete } = await reply({ toolCalls: [{ name: 'get_time', arguments: {} }], content: COUNT, benchmark: { decodeTokensPerSecond: 19.2, prefillTokensPerSecond: 410 } });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][2]).toEqual(expect.objectContaining({ decodeTokensPerSecond: 19.2, prefillTokensPerSecond: 410 }));
  });

  it('never shows a zero engine figure: it is the clock or nothing', async () => {
    const { onComplete } = await reply({ content: COUNT, benchmark: { decodeTokensPerSecond: 0, prefillTokensPerSecond: 0, ttft: 0 } });
    const stats = onComplete.mock.calls[0][2];
    // The fake emits the reply as one token at once: the clock has no rate either, so nothing is shown (0 is hidden).
    expect(stats.decodeTokensPerSecond).toBe(0);
    expect(stats.prefillTokensPerSecond).toBe(0);
  });

  it('a stopped reply reports no speeds at all', async () => {
    const boundary = installNativeBoundary();
    const { liteRTService } = require('../../../src/services/litert');
    await liteRTService.loadModel('/models/gemma-4-E2B-it.litertlm', 'gpu');
    boundary.litert.scriptPartialThenHang('1, 2,');
    const onComplete = jest.fn();
    await liteRTService.sendMessage('count', { onToken: jest.fn(), onReasoning: jest.fn(), onComplete, onError: jest.fn() });
    await new Promise(resolve => setTimeout(resolve, 20));
    await liteRTService.stopGeneration();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][2]).toBeUndefined();
  });
});
