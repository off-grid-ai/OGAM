/**
 * "Use fastest settings" with a Tensor NPU build active, through applyFastestSettings: the NPU leg runs
 * the build on LiteRT, the CPU leg runs the same base model's GGUF on llama.cpp, both answer the shared
 * bench question. The text model is reported on the NPU only when its leg ran there, answered right and beat the CPU.
 *
 * Real: fastestSettings, tensorNpuBench, liteRTService, activeModelService, the residency lock, the
 * store, @offgrid/models. Faked at the device line (nativeBoundary): LiteRTModule (the Pixel 10's NPU
 * probe, its load and its replies) and llama.rn (the CPU bench and its answer).
 */
import { installNativeBoundary } from '../../harness/nativeBoundary';
import { createDownloadedModel } from '../../utils/factories';

const NPU_FILE = 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm';
const PIXEL_10 = { supported: true, vendor: 'google-tensor', soc: 'Tensor G5', tensorGeneration: 5, reason: null };
const COUNT = '1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20';

/** OGAI-E says one word to a model that just loaded on the NPU, so its first real reply is not slow. */
const WARM_UP = { content: 'Hello.' };

function pixel10WithTwin() {
  const boundary = installNativeBoundary({ llama: true });
  boundary.litert.module.getNpuSupport.mockResolvedValue(PIXEL_10);
  const { useAppStore } = require('../../../src/stores');
  const npu = createDownloadedModel({ id: 'npu', engine: 'litert', fileName: NPU_FILE, filePath: `/models/${NPU_FILE}` });
  const twin = createDownloadedModel({ id: 'twin', fileName: 'gemma-3-1b-it-Q4_0.gguf', filePath: '/models/gemma-3-1b-it-Q4_0.gguf' });
  useAppStore.setState({ downloadedModels: [npu, twin], activeModelId: 'npu' });
  // The NPU load comes up on the NPU, as LiteRT reports it on a Pixel 10.
  boundary.litert.module.loadModel.mockResolvedValue({ backend: 'npu', maxNumTokens: 4096 });
  const { applyFastestSettings } = require('../../../src/services/fastestSettings');
  return { boundary, applyFastestSettings };
}

describe('Use fastest settings with a Tensor NPU build', () => {
  it('reports the text model on the NPU when its leg ran there and answered right', async () => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    boundary.litert.scriptTurns([
      WARM_UP,
      { content: COUNT, benchmark: { decodeTokensPerSecond: 25.7, prefillTokensPerSecond: 566, decodeTokenCount: 60 } },
      { content: ' The date, the wind.', benchmark: { ttft: 0.4, prefillTokensPerSecond: 2500 } },
      { content: ' Lisbon.' },
    ]);
    const outcome = await applyFastestSettings();
    expect(outcome.applied).toBe(true);
    expect(outcome.placements.find((p: { modality: string }) => p.modality === 'llm')).toEqual(expect.objectContaining({ place: 'npu' }));
    // The CPU leg is llama.cpp's own timing of the same reply and the same ~1,000-token read.
    expect(outcome.detail).toBe('NPU 25.7 tok/s, first word 0.4 s · CPU 20.0 tok/s, first word 0.1 s');
  }, 60000);

  it('does not name the NPU fastest when the same model runs faster on the CPU', async () => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    boundary.litert.scriptTurns([
      WARM_UP,
      { content: COUNT, benchmark: { decodeTokensPerSecond: 3.2, prefillTokensPerSecond: 90, decodeTokenCount: 60 } },
      { content: ' The date, the wind.', benchmark: { ttft: 0.4 } },
      { content: ' Lisbon.' },
    ]);
    const outcome = await applyFastestSettings();
    expect(outcome.applied).toBe(true);
    expect(outcome.placements.some((p: { modality: string }) => p.modality === 'llm')).toBe(false);
    expect(outcome.detail).toBe('This model runs only on the NPU (3.2 tok/s, first word 0.4 s). On the CPU, Gemma 3 1B finishes its answer sooner (20.0 tok/s, first word 0.1 s).');
  }, 60000);

  it('does not report the text model on the NPU when the NPU did not start', async () => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    boundary.litert.module.loadModel.mockRejectedValue(new Error('Failed to initialize SB'));
    const outcome = await applyFastestSettings();
    expect(outcome.placements.some((p: { modality: string }) => p.modality === 'llm')).toBe(false);
    expect(outcome.detail).toBe('NPU did not run · CPU 20.0 tok/s, first word 0.1 s');
  }, 60000);

  it('does not report the text model on the NPU when the NPU answered wrong', async () => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    boundary.litert.scriptTurns([WARM_UP, { content: COUNT }, { content: ' The date.' }, { content: ' Paris.' }]);
    const outcome = await applyFastestSettings();
    expect(outcome.placements.some((p: { modality: string }) => p.modality === 'llm')).toBe(false);
    expect(outcome.detail).toMatch(/wrong answer/);
  }, 60000);

  // A Galaxy Tab S10+ (Dimensity 9300+) did both on 2026-12-27, and "Use fastest settings" chose its NPU.
  it.each([
    ['said nothing after the long read', [{ content: COUNT }, { content: '' }, { content: ' Lisbon.' }]],
    ['said the word, then repeated the page until it was cut off', [{ content: COUNT }, { content: ' The date.' }, { content: `The secret word is Lisbon. ${'In morning the baker opens shop. '.repeat(120)}` }]],
  ])('does not report the text model on the NPU when the NPU %s', async (_what, turns) => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    boundary.litert.scriptTurns([WARM_UP, ...turns]);
    const outcome = await applyFastestSettings();
    expect(outcome.placements.some((p: { modality: string }) => p.modality === 'llm')).toBe(false);
    expect(outcome.detail).toMatch(/wrong answer/);
  }, 60000);

  // A Pixel 10 with a new driver reads many times faster than its CPU and writes slower: the reply still ends sooner.
  it('names the NPU fastest when it writes slower but its whole reply ends sooner', async () => {
    const { boundary, applyFastestSettings } = pixel10WithTwin();
    // The CPU leg writes 20.0 tok/s with its first word at 0.1 s.
    boundary.litert.scriptTurns([
      WARM_UP,
      { content: COUNT, benchmark: { decodeTokensPerSecond: 19.95, decodeTokenCount: 60 } },
      { content: ' The date, the wind.', benchmark: { ttft: 0.01 } },
      { content: ' Lisbon.' },
    ]);
    const outcome = await applyFastestSettings();
    expect(outcome.placements.find((p: { modality: string }) => p.modality === 'llm')).toEqual(expect.objectContaining({ place: 'npu' }));
    expect(outcome.detail).not.toMatch(/On the CPU/);
  }, 60000);
});
